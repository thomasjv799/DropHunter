output "alb_dns_name" {
  description = "Point a CNAME (or Route 53 alias) for the domain here."
  value       = aws_lb.web.dns_name
}

output "cluster" {
  value = aws_ecs_cluster.main.name
}

output "repository_urls" {
  value = { for name, repo in aws_ecr_repository.app : name => repo.repository_url }
}

output "secret_arn" {
  value = aws_secretsmanager_secret.app.arn
}

output "secret_version_id" {
  description = "Settings version in use. An identifier, not a value."
  value       = var.secret_version_id
}

output "task_definitions" {
  value = merge(
    { web = aws_ecs_task_definition.web.arn },
    var.enable_bot ? { bot = aws_ecs_task_definition.bot[0].arn } : {},
  )
}
