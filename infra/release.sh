#!/usr/bin/env bash
set -euo pipefail

: "${GITHUB_SHA:?Run through the production GitHub workflow}"
: "${GITHUB_RUN_ID:?Missing GitHub run ID}"
: "${GITHUB_RUN_ATTEMPT:?Missing GitHub run attempt}"
[[ "$GITHUB_SHA" =~ ^[0-9a-f]{40}$ ]] || { echo 'Expected a full Git commit SHA' >&2; exit 1; }
tag="${GITHUB_SHA}-${GITHUB_RUN_ID}-${GITHUB_RUN_ATTEMPT}"

if [[ -n "${AWS_RELEASE_CONFIG_PARAMETER:-}" ]]; then
  outputs=$(aws ssm get-parameter --name "$AWS_RELEASE_CONFIG_PARAMETER" --query 'Parameter.Value' --output text)
else
  if [[ "${HOOKRELAY_ENVIRONMENT:-production}" != production ]]; then
    echo 'AWS_RELEASE_CONFIG_PARAMETER is required for the testing release.' >&2
    exit 1
  fi
  # Compatibility with stacks provisioned via the original CDK configuration.
  outputs=$(aws cloudformation describe-stacks --stack-name "${AWS_STACK:-HookrelayProduction}" \
    --query 'Stacks[0].Outputs' --output json | jq -e 'map({key: .OutputKey, value: .OutputValue}) | from_entries')
fi
output() {
  jq -er --arg key "$1" '.[$key] | strings | select(length > 0)' <<< "$outputs"
}

cluster=$(output ClusterName)
if [[ -n "${HOOKRELAY_ENVIRONMENT:-}" && "$cluster" != "hookrelay-$HOOKRELAY_ENVIRONMENT" ]]; then
  echo "The ECS cluster from release configuration does not match $HOOKRELAY_ENVIRONMENT." >&2
  exit 1
fi
api_repo=$(output ApiRepositoryUri)
web_repo=$(output WebRepositoryUri)
registry=${api_repo%%/*}
aws ecr get-login-password | docker login --username AWS --password-stdin "$registry"
trap 'docker logout "$registry" >/dev/null 2>&1 || true' EXIT

build_image() {
  local dockerfile="$1" repository="$2" metadata
  metadata=$(mktemp)
  docker buildx build --platform linux/arm64 --provenance=false --sbom=false \
    --metadata-file "$metadata" --file "$dockerfile" --tag "$repository:$tag" --push . >&2
  printf '%s@%s\n' "$repository" "$(jq -er '."containerimage.digest"' "$metadata")"
  rm -f "$metadata"
}
api_image=$(build_image apps/api/Dockerfile "$api_repo")
web_image=$(build_image apps/web/Dockerfile "$web_repo")

register_revision() {
  local base image definition
  base=$(output "$1")
  image="$2"
  definition=$(
    aws ecs describe-task-definition --task-definition "$base" --query taskDefinition --output json |
      jq -ce --arg image "$image" '{
        family, taskRoleArn, executionRoleArn, networkMode, containerDefinitions,
        volumes, placementConstraints, requiresCompatibilities, cpu, memory, runtimePlatform
      } | (.containerDefinitions[] | select(.name == "app").image) = $image'
  )
  aws ecs register-task-definition --cli-input-json "$definition" \
    --query 'taskDefinition.taskDefinitionArn' --output text
}
migration_definition=$(register_revision BaseTaskMigrate "$api_image")
network=$(jq -cn --arg subnets "$(output PublicSubnets)" --arg group "$(output MigrationSecurityGroupId)" \
  '{awsvpcConfiguration:{subnets:($subnets | split(",")),securityGroups:[$group],assignPublicIp:"ENABLED"}}')
migration=$(aws ecs run-task --cluster "$cluster" --task-definition "$migration_definition" \
  --launch-type FARGATE --platform-version 1.4.0 --network-configuration "$network" \
  --client-token "migrate-$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT")
if ! migration_task=$(jq -er 'select(.failures | length == 0) | .tasks[0].taskArn' <<< "$migration"); then
  jq -c '.failures' <<< "$migration" >&2
  exit 1
fi
aws ecs wait tasks-stopped --cluster "$cluster" --tasks "$migration_task"
result=$(aws ecs describe-tasks --cluster "$cluster" --tasks "$migration_task")
if ! jq -e '.tasks[0].containers[] | select(.name == "app") | .exitCode == 0' <<< "$result" >/dev/null; then
  echo "Migration did not succeed. Services were not updated. See /ecs/$cluster/migrate." >&2
  jq -c '.tasks[0] | {stopCode, stoppedReason}' <<< "$result" >&2
  exit 1
fi

release_service() {
  local service="$cluster-$1" revision state
  revision=$(register_revision "$2" "$3")
  aws ecs update-service --cluster "$cluster" --service "$service" \
    --task-definition "$revision" --desired-count 1 >/dev/null
  aws ecs wait services-stable --cluster "$cluster" --services "$service"
  state=$(aws ecs describe-services --cluster "$cluster" --services "$service")
  jq -e --arg revision "$revision" '.services[0] |
    .taskDefinition == $revision and .runningCount == 1 and
    any(.deployments[]; .status == "PRIMARY" and .taskDefinition == $revision and .rolloutState == "COMPLETED")' \
    <<< "$state" >/dev/null || { echo "$service did not stabilize on the requested task revision" >&2; return 1; }
  echo "$service is stable at $revision"
}

release_service api BaseTaskApi "$api_image"
release_service worker BaseTaskWorker "$api_image"
release_service web BaseTaskWeb "$web_image"
