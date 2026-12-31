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
resolve_existing_image() {
  local repository="$1" digest
  digest=$(docker buildx imagetools inspect "$repository:$HOOKRELAY_EXISTING_IMAGE_TAG" |
    awk '$1 == "Digest:" && !seen {print $2; seen=1}')
  [[ "$digest" =~ ^sha256:[0-9a-f]{64}$ ]] || { echo "Could not resolve the immutable image digest for $repository" >&2; return 1; }
  printf '%s@%s\n' "$repository" "$digest"
}

if [[ -n "${HOOKRELAY_EXISTING_IMAGE_TAG:-}" ]]; then
  if [[ "${HOOKRELAY_ENVIRONMENT:-}" != testing || ! "$HOOKRELAY_EXISTING_IMAGE_TAG" =~ ^[a-f0-9]{40}-[0-9]+-[0-9]+$ ]]; then
    echo 'Existing image tags must be immutable release tags and are supported only in testing.' >&2
    exit 1
  fi
  api_image=$(resolve_existing_image "$api_repo")
  web_image=$(resolve_existing_image "$web_repo")
else
  api_image=$(build_image apps/api/Dockerfile "$api_repo")
  web_image=$(build_image apps/web/Dockerfile "$web_repo")
fi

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

service_on_revision() {
  jq -e --arg revision "$2" '.services[0] |
    .taskDefinition == $revision and .desiredCount == 1 and .runningCount == 1 and .pendingCount == 0 and
    any(.deployments[]; .status == "PRIMARY" and .taskDefinition == $revision and .rolloutState == "COMPLETED")' \
    <<< "$1" >/dev/null
}

release_service() {
  local service="$cluster-$1" revision state current_revision current_image attempt
  state=$(aws ecs describe-services --cluster "$cluster" --services "$service" --output json)
  current_revision=$(jq -er '.services[0].taskDefinition' <<< "$state")
  if service_on_revision "$state" "$current_revision"; then
    current_image=$(aws ecs describe-task-definition --task-definition "$current_revision" \
      --query 'taskDefinition.containerDefinitions[?name==`app`].image | [0]' --output text)
    if [[ "$current_image" == "$3" ]]; then
      echo "$service is already stable at $current_revision with the requested image"
      return
    fi
  fi
  revision=$(register_revision "$2" "$3")
  aws ecs update-service --cluster "$cluster" --service "$service" \
    --task-definition "$revision" --desired-count 1 >/dev/null
  aws ecs wait services-stable --cluster "$cluster" --services "$service"
  # The ECS waiter can return before the primary deployment reports COMPLETED.
  for ((attempt = 0; attempt < 18; attempt++)); do
    state=$(aws ecs describe-services --cluster "$cluster" --services "$service" --output json)
    if service_on_revision "$state" "$revision"; then
      echo "$service is stable at $revision"
      return
    fi
    if jq -e --arg revision "$revision" 'any(.services[0].deployments[];
        .taskDefinition == $revision and .rolloutState == "FAILED")' <<< "$state" >/dev/null; then break; fi
    sleep 10
  done
  echo "$service did not stabilize on the requested task revision" >&2
  return 1
}
release_service api BaseTaskApi "$api_image"
release_service worker BaseTaskWorker "$api_image"
release_service web BaseTaskWeb "$web_image"
