output "target_group_arns" {
  value      = { for name, group in aws_lb_target_group.this : name => group.arn }
  depends_on = [aws_lb_listener_rule.host]
}
