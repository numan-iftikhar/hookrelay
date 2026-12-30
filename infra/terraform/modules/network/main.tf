data "aws_availability_zones" "available" {
  state            = "available"
  exclude_zone_ids = ["use1-az3"]
}

locals {
  azs    = slice(sort(data.aws_availability_zones.available.zone_ids), 0, 2)
  groups = toset(["alb", "api", "web", "worker", "migrate", "database", "redis"])
  links = {
    alb_api      = { source = "alb", target = "api", port = 3000 }
    alb_web      = { source = "alb", target = "web", port = 3000 }
    api_db       = { source = "api", target = "database", port = 5432 }
    worker_db    = { source = "worker", target = "database", port = 5432 }
    migrate_db   = { source = "migrate", target = "database", port = 5432 }
    api_redis    = { source = "api", target = "redis", port = 6379 }
    worker_redis = { source = "worker", target = "redis", port = 6379 }
  }
}

resource "aws_vpc" "this" {
  cidr_block           = "10.42.0.0/16"
  enable_dns_support   = true
  enable_dns_hostnames = true
  tags                 = { Name = var.name }
}

resource "aws_internet_gateway" "this" {
  vpc_id = aws_vpc.this.id
}

resource "aws_subnet" "public" {
  for_each             = { for index, zone in local.azs : tostring(index) => zone }
  vpc_id               = aws_vpc.this.id
  availability_zone_id = each.value
  cidr_block           = cidrsubnet(aws_vpc.this.cidr_block, 8, tonumber(each.key))
  tags                 = { Name = "${var.name}-public-${each.key}" }
}

resource "aws_subnet" "isolated" {
  for_each             = aws_subnet.public
  vpc_id               = aws_vpc.this.id
  availability_zone_id = each.value.availability_zone_id
  cidr_block           = cidrsubnet(aws_vpc.this.cidr_block, 8, tonumber(each.key) + 10)
  tags                 = { Name = "${var.name}-isolated-${each.key}" }
}

resource "aws_subnet" "edge" {
  for_each             = var.testing ? aws_subnet.public : {}
  vpc_id               = aws_vpc.this.id
  availability_zone_id = each.value.availability_zone_id
  cidr_block           = cidrsubnet(aws_vpc.this.cidr_block, 8, tonumber(each.key) + 20)
  tags                 = { Name = "${var.name}-edge-${each.key}" }
}

resource "aws_route_table" "public" {
  vpc_id = aws_vpc.this.id
}

resource "aws_route" "internet" {
  route_table_id         = aws_route_table.public.id
  destination_cidr_block = "0.0.0.0/0"
  gateway_id             = aws_internet_gateway.this.id
}

resource "aws_route_table" "isolated" {
  vpc_id = aws_vpc.this.id
}

resource "aws_route_table_association" "public" {
  for_each       = aws_subnet.public
  subnet_id      = each.value.id
  route_table_id = aws_route_table.public.id
}

resource "aws_route_table_association" "isolated" {
  for_each       = aws_subnet.isolated
  subnet_id      = each.value.id
  route_table_id = aws_route_table.isolated.id
}

resource "aws_route_table_association" "edge" {
  for_each       = aws_subnet.edge
  subnet_id      = each.value.id
  route_table_id = aws_route_table.isolated.id
}

resource "aws_security_group" "this" {
  for_each    = local.groups
  name_prefix = "${var.name}-${each.key}-"
  description = "Hookrelay ${each.key}"
  vpc_id      = aws_vpc.this.id

  lifecycle {
    create_before_destroy = true
  }
}

resource "aws_vpc_security_group_ingress_rule" "public_https" {
  count             = var.testing ? 0 : 1
  security_group_id = aws_security_group.this["alb"].id
  cidr_ipv4         = "0.0.0.0/0"
  from_port         = 443
  to_port           = 443
  ip_protocol       = "tcp"
}

moved {
  from = aws_vpc_security_group_ingress_rule.public_https
  to   = aws_vpc_security_group_ingress_rule.public_https[0]
}

data "aws_ec2_managed_prefix_list" "cloudfront" {
  count = var.testing ? 1 : 0
  name  = "com.amazonaws.global.cloudfront.origin-facing"
}

resource "aws_vpc_security_group_ingress_rule" "cloudfront" {
  count             = var.testing ? 1 : 0
  security_group_id = aws_security_group.this["alb"].id
  prefix_list_id    = data.aws_ec2_managed_prefix_list.cloudfront[0].id
  from_port         = 80
  to_port           = 80
  ip_protocol       = "tcp"
}

resource "aws_vpc_security_group_ingress_rule" "internal" {
  for_each                     = local.links
  security_group_id            = aws_security_group.this[each.value.target].id
  referenced_security_group_id = aws_security_group.this[each.value.source].id
  from_port                    = each.value.port
  to_port                      = each.value.port
  ip_protocol                  = "tcp"
}

resource "aws_vpc_security_group_egress_rule" "internal" {
  for_each                     = local.links
  security_group_id            = aws_security_group.this[each.value.source].id
  referenced_security_group_id = aws_security_group.this[each.value.target].id
  from_port                    = each.value.port
  to_port                      = each.value.port
  ip_protocol                  = "tcp"
}

resource "aws_vpc_security_group_egress_rule" "task_https" {
  for_each          = toset(["api", "web", "migrate"])
  security_group_id = aws_security_group.this[each.key].id
  cidr_ipv4         = "0.0.0.0/0"
  from_port         = 443
  to_port           = 443
  ip_protocol       = "tcp"
}

resource "aws_vpc_security_group_egress_rule" "worker_webhooks" {
  description       = "Customer HTTPS endpoints can use custom ports; worker verifies destination IPs"
  security_group_id = aws_security_group.this["worker"].id
  cidr_ipv4         = "0.0.0.0/0"
  from_port         = 1
  to_port           = 65535
  ip_protocol       = "tcp"
}
