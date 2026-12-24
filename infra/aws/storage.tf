# infra/deploy creates everything in this file first, then pushes the images and
# writes the secret value, and only then creates the services that need them.

resource "aws_ecr_repository" "app" {
  for_each = toset(["web", "bot"])

  name                 = "${var.name}-${each.key}"
  image_tag_mutability = "IMMUTABLE"
  force_delete         = true # Images are rebuilt from Git; `down` should not get stuck on them.

  image_scanning_configuration {
    scan_on_push = true
  }
}

resource "aws_ecr_lifecycle_policy" "app" {
  for_each = aws_ecr_repository.app

  repository = each.value.name
  policy = jsonencode({
    rules = [{
      rulePriority = 1
      description  = "Keep the ten newest images"
      selection    = { tagStatus = "any", countType = "imageCountMoreThan", countNumber = 10 }
      action       = { type = "expire" }
    }]
  })
}

# Deliberately empty: a value managed here would be stored in Terraform state.
# name_prefix lets `up` work again while a deleted secret waits out its recovery window.
resource "aws_secretsmanager_secret" "app" {
  name_prefix             = "${var.name}-"
  description             = "DropHunter settings, written by infra/deploy"
  recovery_window_in_days = 7
}
