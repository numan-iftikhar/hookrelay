data "aws_partition" "current" {}
data "aws_caller_identity" "current" {}

locals {
  services = toset(["api", "worker", "web"])
  task_types = {
    api = {
      repository  = "api", command = null, accepts_http = true,
      environment = merge(local.database_env, local.redis_env, { RUN_WORKER = "false", RUN_SWEEPER = "false" })
      secrets     = local.delivery_secrets
    }
    worker = {
      repository  = "api", command = ["node", "apps/api/dist/worker-main.js"], accepts_http = false,
      environment = merge(local.database_env, local.redis_env, { RUN_WORKER = "true", RUN_SWEEPER = "true" })
      secrets     = local.delivery_secrets
    }
    web = {
      repository  = "web", command = null, accepts_http = true,
      environment = { API_URL = var.api_url }
      secrets     = {}
    }
    migrate = {
      repository  = "api", command = ["node", "apps/api/dist/db/migrate.js"], accepts_http = false,
      environment = local.database_env
      secrets     = local.database_secrets
    }
  }

  database_env = {
    DB_HOST = var.database.host
    DB_PORT = tostring(var.database.port)
    DB_NAME = var.database.name
    DB_TLS  = "true"
  }
  redis_env = {
    REDIS_HOST = var.redis.host
    REDIS_PORT = tostring(var.redis.port)
    REDIS_TLS  = "true"
  }
  database_secrets = {
    DB_USER     = "${var.database.secret_arn}:username::"
    DB_PASSWORD = "${var.database.secret_arn}:password::"
  }
  delivery_secrets = merge(local.database_secrets, {
    SECRET_ENCRYPTION_KEY = var.key_secret_arn
  })
  exec_secret_arns = {
    api     = [var.database.secret_arn, var.key_secret_arn]
    worker  = [var.database.secret_arn, var.key_secret_arn]
    migrate = [var.database.secret_arn]
    web     = []
  }
}

resource "aws_ecs_cluster" "this" {
  name = var.name
}

resource "aws_ecr_repository" "this" {
  for_each             = toset(["api", "web"])
  name                 = "${var.name}-${each.key}"
  image_tag_mutability = "IMMUTABLE"
  force_delete         = true

  image_scanning_configuration {
    scan_on_push = true
  }
}

resource "aws_ecr_lifecycle_policy" "untagged" {
  for_each   = aws_ecr_repository.this
  repository = each.value.name
  policy = jsonencode({
    rules = [{
      rulePriority = 1
      description  = "Remove untagged artifacts after seven days"
      selection    = { tagStatus = "untagged", countType = "sinceImagePushed", countUnit = "days", countNumber = 7 }
      action       = { type = "expire" }
    }]
  })
}

resource "aws_cloudwatch_log_group" "this" {
  for_each          = local.task_types
  name              = "/ecs/${var.name}/${each.key}"
  retention_in_days = 7
}

data "aws_iam_policy_document" "ecs_trust" {
  statement {
    actions = ["sts:AssumeRole"]

    principals {
      type        = "Service"
      identifiers = ["ecs-tasks.amazonaws.com"]
    }

    condition {
      test     = "StringEquals"
      variable = "aws:SourceAccount"
      values   = [data.aws_caller_identity.current.account_id]
    }

    condition {
      test     = "ArnLike"
      variable = "aws:SourceArn"
      values   = ["arn:${data.aws_partition.current.partition}:ecs:${var.region}:${data.aws_caller_identity.current.account_id}:*"]
    }
  }
}

resource "aws_iam_role" "execution" {
  for_each           = local.task_types
  name               = "${var.name}-${each.key}-execution"
  assume_role_policy = data.aws_iam_policy_document.ecs_trust.json
}

resource "aws_iam_role" "task" {
  for_each           = local.task_types
  name               = "${var.name}-${each.key}-task"
  assume_role_policy = data.aws_iam_policy_document.ecs_trust.json
}

data "aws_iam_policy_document" "execution" {
  for_each = local.task_types

  statement {
    actions   = ["ecr:GetAuthorizationToken"]
    resources = ["*"]
  }
  statement {
    actions   = ["ecr:BatchCheckLayerAvailability", "ecr:BatchGetImage", "ecr:GetDownloadUrlForLayer"]
    resources = [aws_ecr_repository.this[each.value.repository].arn]
  }
  statement {
    actions   = ["logs:CreateLogStream", "logs:PutLogEvents"]
    resources = ["${aws_cloudwatch_log_group.this[each.key].arn}:log-stream:*"]
  }

  dynamic "statement" {
    for_each = each.key == "web" ? [] : [local.exec_secret_arns[each.key]]
    content {
      actions   = ["secretsmanager:GetSecretValue"]
      resources = statement.value
    }
  }
}

resource "aws_iam_role_policy" "execution" {
  for_each = local.task_types
  name     = "task-execution"
  role     = aws_iam_role.execution[each.key].id
  policy   = data.aws_iam_policy_document.execution[each.key].json
}

resource "aws_ecs_task_definition" "this" {
  for_each                 = local.task_types
  family                   = "${var.name}-${each.key}"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = 256
  memory                   = 512
  execution_role_arn       = aws_iam_role.execution[each.key].arn
  task_role_arn            = aws_iam_role.task[each.key].arn

  runtime_platform {
    operating_system_family = "LINUX"
    cpu_architecture        = "ARM64"
  }

  container_definitions = jsonencode([merge({
    name      = "app"
    image     = "${aws_ecr_repository.this[each.value.repository].repository_url}:unreleased"
    essential = true
    user      = "1000"
    environment = [
      for key, value in merge({ NODE_ENV = "production" }, each.value.environment) : { name = key, value = value }
    ]
    secrets = [
      for key, value in each.value.secrets : { name = key, valueFrom = value }
    ]
    portMappings = each.value.accepts_http ? [{ containerPort = 3000, protocol = "tcp" }] : []
    logConfiguration = {
      logDriver = "awslogs"
      options = {
        awslogs-group         = aws_cloudwatch_log_group.this[each.key].name
        awslogs-region        = var.region
        awslogs-stream-prefix = each.key
      }
    }
  }, each.value.command == null ? {} : { command = each.value.command })])

  depends_on = [aws_iam_role_policy.execution]
}

resource "aws_ecs_service" "this" {
  for_each                           = local.services
  name                               = "${var.name}-${each.key}"
  cluster                            = aws_ecs_cluster.this.arn
  task_definition                    = aws_ecs_task_definition.this[each.key].arn
  launch_type                        = "FARGATE"
  platform_version                   = "1.4.0"
  desired_count                      = 0
  deployment_minimum_healthy_percent = 100
  deployment_maximum_percent         = 200
  health_check_grace_period_seconds  = each.key == "worker" ? null : 90
  force_delete                       = true

  network_configuration {
    subnets          = var.public_subnet_ids
    security_groups  = [var.security_groups[each.key]]
    assign_public_ip = true
  }

  dynamic "load_balancer" {
    for_each = each.key == "worker" ? [] : [var.target_groups[each.key]]
    content {
      target_group_arn = load_balancer.value
      container_name   = "app"
      container_port   = 3000
    }
  }

  deployment_circuit_breaker {
    enable   = true
    rollback = true
  }

  # The release workflow sets these after a successful migration and manages later revisions.
  lifecycle {
    ignore_changes = [task_definition, desired_count]
  }
}
