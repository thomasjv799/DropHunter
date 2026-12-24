# Offline: the provider is mocked, so no credentials and no AWS calls.
mock_provider "aws" {
  mock_data "aws_availability_zones" {
    defaults = { names = ["ap-south-1a", "ap-south-1b", "ap-south-1c"] }
  }
  mock_data "aws_caller_identity" {
    defaults = { account_id = "123456789012" }
  }
  mock_resource "aws_secretsmanager_secret" {
    defaults = { arn = "arn:aws:secretsmanager:ap-south-1:123456789012:secret:drophunter-test" }
  }
  mock_resource "aws_iam_role" {
    defaults = { arn = "arn:aws:iam::123456789012:role/test" }
  }
  mock_resource "aws_lb" {
    defaults = { arn = "arn:aws:elasticloadbalancing:ap-south-1:123456789012:loadbalancer/app/test/1" }
  }
  mock_resource "aws_lb_target_group" {
    defaults = { arn = "arn:aws:elasticloadbalancing:ap-south-1:123456789012:targetgroup/test/1" }
  }
  mock_resource "aws_lb_listener" {
    defaults = { arn = "arn:aws:elasticloadbalancing:ap-south-1:123456789012:listener/app/test/1/1" }
  }
  mock_resource "aws_ecs_task_definition" {
    defaults = { arn = "arn:aws:ecs:ap-south-1:123456789012:task-definition/test:1" }
  }
}

variables {
  certificate_arn   = "arn:aws:acm:ap-south-1:123456789012:certificate/test"
  image_tag         = "0000000000000000000000000000000000000000"
  secret_version_id = "version-1"
  web_secret_keys   = ["DATABASE_URL", "WEB_SECRET_KEY"]
}

run "web_only" {
  assert {
    condition     = length(aws_ecs_service.bot) == 0
    error_message = "The bot must be off by default."
  }
  assert {
    condition = (
      aws_vpc_security_group_ingress_rule.web.cidr_ipv4 == null &&
      aws_vpc_security_group_ingress_rule.web.referenced_security_group_id == aws_security_group.alb.id
    )
    error_message = "Web tasks must accept traffic from the load balancer only."
  }
  assert {
    condition     = aws_lb_listener.http.default_action[0].redirect[0].protocol == "HTTPS"
    error_message = "HTTP must redirect to HTTPS."
  }
  assert {
    condition = jsondecode(aws_ecs_task_definition.web.container_definitions)[0].secrets[0] == {
      name      = "DATABASE_URL"
      valueFrom = "arn:aws:secretsmanager:ap-south-1:123456789012:secret:drophunter-test:DATABASE_URL::version-1"
    }
    error_message = "Settings must be secret references pinned to a version."
  }
}

run "with_bot" {
  variables {
    enable_bot      = true
    bot_secret_keys = ["DATABASE_URL", "DISCORD_BOT_TOKEN"]
  }

  assert {
    condition = (
      aws_ecs_service.bot[0].desired_count == 1 &&
      aws_ecs_service.bot[0].deployment_maximum_percent == 100 &&
      aws_ecs_service.bot[0].deployment_minimum_healthy_percent == 0 &&
      aws_ecs_service.bot[0].availability_zone_rebalancing == "DISABLED"
    )
    error_message = "A deployment must never run two bots at once."
  }
}
