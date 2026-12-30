output "database" {
  value = {
    host       = aws_db_instance.this.address
    port       = aws_db_instance.this.port
    name       = aws_db_instance.this.db_name
    secret_arn = aws_secretsmanager_secret.database.arn
  }
}

output "redis" {
  value = {
    host = aws_elasticache_replication_group.this.primary_endpoint_address
    port = aws_elasticache_replication_group.this.port
  }
}

output "key_secret_arn" {
  value      = aws_secretsmanager_secret.encryption_key.arn
  depends_on = [aws_secretsmanager_secret_version.encryption_key]
}
