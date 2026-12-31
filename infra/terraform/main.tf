provider "aws" {
  region = var.region

  default_tags {
    tags = {
      Project     = "hookrelay"
      Environment = var.environment
      ManagedBy   = "terraform"
    }
  }
}

locals {
  name                    = "hookrelay-${var.environment}"
  testing                 = var.environment == "testing"
  github_repository_parts = split("/", var.github_repository)
  github_oidc_repository = var.github_repository_ids == null ? var.github_repository : format(
    "%s@%s/%s@%s",
    local.github_repository_parts[0], var.github_repository_ids.owner,
    local.github_repository_parts[1], var.github_repository_ids.repository,
  )
  web_host = local.testing ? null : "hookrelay.${var.domain}"
  api_host = local.testing ? null : "api.${local.web_host}"
  api_url  = local.testing ? module.testing_edge[0].api_url : "https://${local.api_host}"
  web_url  = local.testing ? module.testing_edge[0].web_url : "https://${local.web_host}"
}

module "network" {
  source  = "./modules/network"
  name    = local.name
  testing = local.testing
}

module "data" {
  source              = "./modules/data"
  name                = local.name
  subnet_ids          = module.network.isolated_subnet_ids
  database_group_id   = module.network.security_group_ids.database
  redis_group_id      = module.network.security_group_ids.redis
  db_password_version = var.db_password_version
}

moved {
  from = module.edge
  to   = module.edge[0]
}

module "edge" {
  count             = local.testing ? 0 : 1
  source            = "./modules/edge"
  name              = local.name
  vpc_id            = module.network.vpc_id
  public_subnet_ids = module.network.public_subnet_ids
  security_group_id = module.network.security_group_ids.alb
  hosted_zone_id    = var.hosted_zone_id
  api_host          = local.api_host
  web_host          = local.web_host
}

module "testing_edge" {
  count              = local.testing ? 1 : 0
  source             = "./modules/testing_edge"
  name               = local.name
  vpc_id             = module.network.vpc_id
  private_subnet_ids = module.network.edge_subnet_ids
  security_group_id  = module.network.security_group_ids.alb
}

module "compute" {
  source            = "./modules/compute"
  name              = local.name
  region            = var.region
  public_subnet_ids = module.network.public_subnet_ids
  security_groups   = module.network.security_group_ids
  target_groups     = local.testing ? module.testing_edge[0].target_group_arns : module.edge[0].target_group_arns
  database          = module.data.database
  redis             = module.data.redis
  key_secret_arn    = module.data.key_secret_arn
  api_url           = local.api_url
}

resource "aws_ssm_parameter" "release_config" {
  name        = "/hookrelay/${var.environment}/release"
  description = "Non-secret deployment configuration consumed by the Hookrelay release workflow"
  type        = "String"
  value = jsonencode({
    ClusterName              = module.compute.cluster_name
    ApiRepositoryUri         = module.compute.repository_urls.api
    WebRepositoryUri         = module.compute.repository_urls.web
    MigrationSecurityGroupId = module.network.security_group_ids.migrate
    PublicSubnets            = join(",", module.network.public_subnet_ids)
    BaseTaskApi              = module.compute.task_definition_arns.api
    BaseTaskWorker           = module.compute.task_definition_arns.worker
    BaseTaskWeb              = module.compute.task_definition_arns.web
    BaseTaskMigrate          = module.compute.task_definition_arns.migrate
  })
}

module "release_identity" {
  source                   = "./modules/release_identity"
  name                     = local.name
  github_repository        = local.github_oidc_repository
  github_environment       = var.environment
  github_oidc_provider_arn = var.github_oidc_provider_arn
  repository_arns          = module.compute.repository_arns
  execution_and_task_roles = module.compute.role_arns
  cluster_arn              = module.compute.cluster_arn
  service_arns             = module.compute.service_arns
  release_config_arn       = aws_ssm_parameter.release_config.arn
}
