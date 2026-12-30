output "target_group_arns" {
  value      = { for name, group in aws_lb_target_group.this : name => group.arn }
  depends_on = [aws_lb_listener_rule.route]
}

output "web_url" {
  value = "https://${aws_cloudfront_distribution.this.domain_name}"
}

output "api_url" {
  value = "https://${aws_cloudfront_distribution.this.domain_name}${local.api_prefix}"
}
