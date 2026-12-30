output "vpc_id" {
  value = aws_vpc.this.id
}

output "public_subnet_ids" {
  value      = values(aws_subnet.public)[*].id
  depends_on = [aws_route.internet, aws_route_table_association.public]
}

output "isolated_subnet_ids" {
  value      = values(aws_subnet.isolated)[*].id
  depends_on = [aws_route_table_association.isolated]
}

output "security_group_ids" {
  value      = { for name, group in aws_security_group.this : name => group.id }
  depends_on = [aws_vpc_security_group_ingress_rule.cloudfront]
}

output "edge_subnet_ids" {
  value      = values(aws_subnet.edge)[*].id
  depends_on = [aws_route_table_association.edge, aws_internet_gateway.this]
}
