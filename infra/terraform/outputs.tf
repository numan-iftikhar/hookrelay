output "api_url" {
  description = "Public HTTPS API address."
  value       = local.api_url
}

output "web_url" {
  description = "Public HTTPS dashboard address."
  value       = local.web_url
}

output "release_role_arn" {
  description = "Value for the selected GitHub environment variable AWS_RELEASE_ROLE_ARN."
  value       = module.release_identity.role_arn
}

output "release_config_parameter" {
  description = "Value for the selected GitHub environment variable AWS_RELEASE_CONFIG_PARAMETER."
  value       = aws_ssm_parameter.release_config.name
}
