output "cluster_name" {
  value = aws_ecs_cluster.this.name
}

output "cluster_arn" {
  value = aws_ecs_cluster.this.arn
}

output "repository_urls" {
  value = { for name, repo in aws_ecr_repository.this : name => repo.repository_url }
}

output "repository_arns" {
  value = values(aws_ecr_repository.this)[*].arn
}

output "task_definition_arns" {
  value = { for name, task in aws_ecs_task_definition.this : name => task.arn }
}

output "service_arns" {
  value = values(aws_ecs_service.this)[*].id
}

output "role_arns" {
  value = concat(values(aws_iam_role.execution)[*].arn, values(aws_iam_role.task)[*].arn)
}
