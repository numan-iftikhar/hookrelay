locals {
  db_user = "hookrelay"
  db_name = "hookrelay"
}

resource "aws_secretsmanager_secret" "database" {
  name                    = "/${var.name}/database"
  recovery_window_in_days = 0
}

ephemeral "random_password" "database" {
  length  = 40
  special = false
}

resource "aws_secretsmanager_secret_version" "database" {
  secret_id                = aws_secretsmanager_secret.database.id
  secret_string_wo         = jsonencode({ username = local.db_user, password = ephemeral.random_password.database.result })
  secret_string_wo_version = var.db_password_version
}

ephemeral "aws_secretsmanager_secret_version" "database" {
  secret_id  = aws_secretsmanager_secret.database.arn
  version_id = aws_secretsmanager_secret_version.database.version_id
}

resource "aws_secretsmanager_secret" "encryption_key" {
  name                    = "/${var.name}/encryption-key"
  recovery_window_in_days = 0
}

ephemeral "random_password" "encryption_key" {
  length           = 43
  override_special = "+/"
}

resource "aws_secretsmanager_secret_version" "encryption_key" {
  secret_id                = aws_secretsmanager_secret.encryption_key.id
  secret_string_wo         = ephemeral.random_password.encryption_key.result
  secret_string_wo_version = 1
}

resource "aws_db_subnet_group" "this" {
  name       = var.name
  subnet_ids = var.subnet_ids
}

resource "aws_db_parameter_group" "this" {
  name_prefix = "${var.name}-pg17-"
  family      = "postgres17"

  parameter {
    name         = "rds.force_ssl"
    value        = "1"
    apply_method = "pending-reboot"
  }

  lifecycle {
    create_before_destroy = true
  }
}

resource "aws_db_instance" "this" {
  identifier                 = var.name
  engine                     = "postgres"
  engine_version             = "17"
  instance_class             = "db.t4g.micro"
  storage_type               = "gp3"
  allocated_storage          = 20
  storage_encrypted          = true
  db_name                    = local.db_name
  username                   = local.db_user
  password_wo                = jsondecode(ephemeral.aws_secretsmanager_secret_version.database.secret_string).password
  password_wo_version        = var.db_password_version
  db_subnet_group_name       = aws_db_subnet_group.this.name
  parameter_group_name       = aws_db_parameter_group.this.name
  vpc_security_group_ids     = [var.database_group_id]
  port                       = 5432
  publicly_accessible        = false
  multi_az                   = false
  auto_minor_version_upgrade = true
  backup_retention_period    = 1
  deletion_protection        = false
  skip_final_snapshot        = true
  delete_automated_backups   = true
}

resource "aws_elasticache_subnet_group" "this" {
  name       = var.name
  subnet_ids = var.subnet_ids
}

resource "aws_elasticache_parameter_group" "this" {
  name   = "${var.name}-redis7"
  family = "redis7"

  parameter {
    name  = "maxmemory-policy"
    value = "noeviction"
  }
}

resource "aws_elasticache_replication_group" "this" {
  replication_group_id       = var.name
  description                = "Hookrelay single node Redis OSS"
  engine                     = "redis"
  engine_version             = "7.1"
  node_type                  = "cache.t4g.micro"
  num_cache_clusters         = 1
  port                       = 6379
  parameter_group_name       = aws_elasticache_parameter_group.this.name
  subnet_group_name          = aws_elasticache_subnet_group.this.name
  security_group_ids         = [var.redis_group_id]
  automatic_failover_enabled = false
  multi_az_enabled           = false
  at_rest_encryption_enabled = true
  transit_encryption_enabled = true
  transit_encryption_mode    = "required"
  snapshot_retention_limit   = 0
}
