locals {
  routes     = { api = 10, web = 20 }
  api_prefix = "/hookrelay-api"
  methods    = ["DELETE", "GET", "HEAD", "OPTIONS", "PATCH", "POST", "PUT"]
}

resource "aws_lb" "this" {
  name               = var.name
  internal           = true
  load_balancer_type = "application"
  security_groups    = [var.security_group_id]
  subnets            = var.private_subnet_ids
}

resource "aws_lb_listener" "private_http" {
  load_balancer_arn = aws_lb.this.arn
  protocol          = "HTTP"
  port              = 80

  default_action {
    type = "fixed-response"
    fixed_response {
      status_code  = "404"
      content_type = "text/plain"
    }
  }
}

resource "aws_lb_target_group" "this" {
  for_each             = local.routes
  name_prefix          = each.key == "api" ? "hrt-a-" : "hrt-w-"
  port                 = 3000
  protocol             = "HTTP"
  target_type          = "ip"
  vpc_id               = var.vpc_id
  deregistration_delay = 30

  health_check {
    path    = each.key == "api" ? "/health/ready" : "/login"
    matcher = "200"
  }

  lifecycle {
    create_before_destroy = true
  }
}

resource "aws_lb_listener_rule" "block_metrics" {
  listener_arn = aws_lb_listener.private_http.arn
  priority     = 5

  action {
    type = "fixed-response"
    fixed_response {
      status_code  = "404"
      content_type = "text/plain"
    }
  }

  condition {
    path_pattern {
      values = ["/metrics", "/metrics/*"]
    }
  }
}

resource "aws_lb_listener_rule" "route" {
  for_each     = local.routes
  listener_arn = aws_lb_listener.private_http.arn
  priority     = each.value

  action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.this[each.key].arn
  }

  # CloudFront sets this origin header independently of any viewer-supplied value.
  condition {
    http_header {
      http_header_name = "X-Hookrelay-Route"
      values           = [each.key]
    }
  }
}

resource "aws_cloudfront_vpc_origin" "this" {
  vpc_origin_endpoint_config {
    name                   = var.name
    arn                    = aws_lb.this.arn
    http_port              = 80
    https_port             = 443
    origin_protocol_policy = "http-only"

    origin_ssl_protocols {
      items    = ["TLSv1.2"]
      quantity = 1
    }
  }

  depends_on = [aws_lb_listener.private_http]
}

data "aws_cloudfront_cache_policy" "disabled" {
  name = "Managed-CachingDisabled"
}

data "aws_cloudfront_origin_request_policy" "application" {
  name = "Managed-AllViewerExceptHostHeader"
}

resource "aws_cloudfront_function" "api_path" {
  name    = "${var.name}-api-path"
  runtime = "cloudfront-js-2.0"
  comment = "Remove the testing API prefix before forwarding to NestJS"
  publish = true
  code    = templatefile("${path.module}/api-path.js.tftpl", { api_prefix = local.api_prefix })
}

resource "aws_cloudfront_distribution" "this" {
  enabled         = true
  is_ipv6_enabled = true
  comment         = "Hookrelay testing HTTPS"
  price_class     = "PriceClass_100"

  dynamic "origin" {
    for_each = local.routes
    content {
      origin_id   = origin.key
      domain_name = aws_lb.this.dns_name

      vpc_origin_config {
        vpc_origin_id = aws_cloudfront_vpc_origin.this.id
      }

      custom_header {
        name  = "X-Hookrelay-Route"
        value = origin.key
      }
    }
  }

  default_cache_behavior {
    target_origin_id         = "web"
    viewer_protocol_policy   = "https-only"
    allowed_methods          = local.methods
    cached_methods           = ["GET", "HEAD"]
    cache_policy_id          = data.aws_cloudfront_cache_policy.disabled.id
    origin_request_policy_id = data.aws_cloudfront_origin_request_policy.application.id
  }

  dynamic "ordered_cache_behavior" {
    for_each = [local.api_prefix, "${local.api_prefix}/*"]
    content {
      path_pattern             = ordered_cache_behavior.value
      target_origin_id         = "api"
      viewer_protocol_policy   = "https-only"
      allowed_methods          = local.methods
      cached_methods           = ["GET", "HEAD"]
      cache_policy_id          = data.aws_cloudfront_cache_policy.disabled.id
      origin_request_policy_id = data.aws_cloudfront_origin_request_policy.application.id

      function_association {
        event_type   = "viewer-request"
        function_arn = aws_cloudfront_function.api_path.arn
      }
    }
  }

  dynamic "custom_error_response" {
    for_each = toset([403, 404, 500, 502, 503, 504])
    content {
      error_code            = custom_error_response.value
      error_caching_min_ttl = 0
    }
  }

  restrictions {
    geo_restriction {
      restriction_type = "none"
    }
  }

  viewer_certificate {
    cloudfront_default_certificate = true
  }
}
