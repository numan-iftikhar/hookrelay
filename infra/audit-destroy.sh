#!/usr/bin/env bash
set -euo pipefail

usage() { echo 'Usage: audit-destroy.sh capture|capture-terraform|report path/to/inventory.json' >&2; exit 2; }
[[ $# -eq 2 ]] || usage
mode=$1
inventory=$2
export AWS_PAGER=""
aws_read() {
  aws --profile "${AWS_PROFILE:-hookrelay}" --region "${AWS_REGION:-us-east-1}" --output json "$@"
}

if [[ "$mode" == capture ]]; then
  aws_read cloudformation list-stack-resources --stack-name HookrelayProduction > "$inventory"
  echo "Saved stack resource IDs to $inventory."
  exit
fi
if [[ "$mode" == capture-terraform ]]; then
  terraform_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/terraform" && pwd)
  terraform -chdir="$terraform_dir" show -json | jq -e '
    def resources: .resources[]?, (.child_modules[]? | resources);
    def types: {
      aws_db_instance: {type: "AWS::RDS::DBInstance", field: "identifier"},
      aws_elasticache_replication_group: {type: "AWS::ElastiCache::ReplicationGroup", field: "replication_group_id"},
      aws_lb: {type: "AWS::ElasticLoadBalancingV2::LoadBalancer", field: "arn"},
      aws_ecr_repository: {type: "AWS::ECR::Repository", field: "name"},
      aws_cloudwatch_log_group: {type: "AWS::Logs::LogGroup", field: "name"},
      aws_secretsmanager_secret: {type: "AWS::SecretsManager::Secret", field: "arn"},
      aws_ecs_cluster: {type: "AWS::ECS::Cluster", field: "arn"},
      aws_cloudfront_distribution: {type: "AWS::CloudFront::Distribution", field: "id"}
    };
    .values.root_module | {StackResourceSummaries: [
      resources | select(.mode == "managed") | (types[.type]) as $entry |
      select($entry != null) |
      {ResourceType: $entry.type, PhysicalResourceId: .values[$entry.field]}
    ]} | select(.StackResourceSummaries | length > 0)
  ' > "$inventory"
  echo "Saved Terraform resource IDs to $inventory."
  exit
fi
[[ "$mode" == report && -s "$inventory" ]] || usage

ids() {
  jq -c --arg type "$1" '[.StackResourceSummaries[] | select(.ResourceType == $type) | .PhysicalResourceId]' "$inventory"
}

failed=0
show() {
  local title="$1" resource_ids="$2" array_path="$3" id_key="$4" report_key="$5" result
  shift 5
  if result=$(aws_read "$@" | jq --argjson ids "$resource_ids" --arg array "$array_path" --arg id "$id_key" --arg report "$report_key" \
    '[(getpath($array | split(".")) // [])[] | .[$id] as $value | select($ids | index($value)) | .[$report]]'); then
    printf '%s: %s\n' "$title" "$result"
  else
    printf '%s: check failed\n' "$title" >&2
    failed=1
  fi
}

db_ids=$(ids AWS::RDS::DBInstance)
redis_ids=$(ids AWS::ElastiCache::ReplicationGroup)
show 'RDS instances' "$db_ids" DBInstances DBInstanceIdentifier DBInstanceIdentifier rds describe-db-instances
show 'RDS snapshots (source instance)' "$db_ids" DBSnapshots DBInstanceIdentifier DBSnapshotIdentifier rds describe-db-snapshots
show 'RDS retained automated backups (source instance)' "$db_ids" DBInstanceAutomatedBackups DBInstanceIdentifier DBInstanceAutomatedBackupsArn rds describe-db-instance-automated-backups
show 'Redis replication groups' "$redis_ids" ReplicationGroups ReplicationGroupId ReplicationGroupId elasticache describe-replication-groups
show 'Redis snapshots (source group)' "$redis_ids" Snapshots ReplicationGroupId SnapshotName elasticache describe-snapshots
distribution_ids=$(ids AWS::CloudFront::Distribution)
if [[ "$distribution_ids" != '[]' ]]; then
  show 'CloudFront distributions' "$distribution_ids" DistributionList.Items Id Id cloudfront list-distributions
fi
show 'Application load balancers' "$(ids AWS::ElasticLoadBalancingV2::LoadBalancer)" LoadBalancers LoadBalancerArn LoadBalancerArn elbv2 describe-load-balancers
show 'ECR repositories' "$(ids AWS::ECR::Repository)" repositories repositoryName repositoryName ecr describe-repositories
show 'CloudWatch log groups' "$(ids AWS::Logs::LogGroup)" logGroups logGroupName logGroupName logs describe-log-groups --log-group-name-prefix /ecs/hookrelay-
show 'Active Secrets Manager secrets' "$(ids AWS::SecretsManager::Secret)" SecretList ARN ARN secretsmanager list-secrets

if ! cluster_arns=$(aws_read ecs list-clusters | jq -r --argjson ids "$(ids AWS::ECS::Cluster)" \
  '.clusterArns[] | . as $arn | ($arn | split("/") | last) as $name | select(($ids | index($arn)) or ($ids | index($name)))'); then
  echo 'ECS clusters: check failed' >&2
  failed=1
elif [[ -n "$cluster_arns" ]]; then
  while IFS= read -r cluster; do
    printf 'ECS tasks in %s: ' "$cluster"
    aws_read ecs list-tasks --cluster "$cluster" --desired-status RUNNING --query taskArns || failed=1
  done <<< "$cluster_arns"
else
  echo "ECS tasks: []"
fi

exit "$failed"
