# shellcheck shell=bash
# ECS Fargate behind an HTTPS load balancer, managed by Terraform or OpenTofu.

AWS_DIR="$INFRA_DIR/aws"
TF_BIN=""

target_check() {
  local arn region
  arn=$(setting ACM_CERTIFICATE_ARN)
  region=$(setting AWS_REGION)
  [[ $region =~ ^[a-z]{2}(-[a-z]+)+-[0-9]$ ]] || problem "AWS_REGION must be a region name such as ap-south-1."
  if [ "$ACTION" = plan ] || [ "$ACTION" = up ]; then
    require ACM_CERTIFICATE_ARN
    case "$arn" in
      '' | arn:aws*:acm:"$region":*:certificate/*) ;;
      *) problem "ACM_CERTIFICATE_ARN must be a certificate ARN in AWS_REGION." ;;
    esac
  fi
}

aws_cli() { aws --region "$(setting AWS_REGION)" --no-cli-pager "$@"; }
tf() { "$TF_BIN" "-chdir=$AWS_DIR" "$@"; }

tf_output() { # name; empty when nothing is deployed
  local value
  value=$(tf output -no-color -raw "$1" 2>/dev/null) || return 0
  # OpenTofu reports an empty state on stdout and still succeeds.
  case "$value" in *"No outputs found"*) return 0 ;; esac
  printf '%s' "$value"
}

# Terraform receives setting names and identifiers. Values never go near it.
tf_setup() {
  if command -v terraform >/dev/null 2>&1; then TF_BIN=terraform
  elif command -v tofu >/dev/null 2>&1; then TF_BIN=tofu
  else die "Install these first: terraform (or tofu)"; fi

  if [ -f "$AWS_DIR/backend.hcl" ]; then
    printf 'terraform {\n  backend "s3" {}\n}\n' >"$AWS_DIR/backend_override.tf"
    tf init -input=false -backend-config=backend.hcl >/dev/null ||
      die "Could not initialise the S3 backend. If you just added backend.hcl, move the existing state once with:
  $TF_BIN -chdir=infra/aws init -migrate-state -backend-config=backend.hcl"
  else
    [ ! -f "$AWS_DIR/backend_override.tf" ] ||
      die "infra/aws/backend.hcl is missing, but this checkout uses remote state. Restore it."
    tf init -input=false >/dev/null
  fi

  export TF_IN_AUTOMATION=1 TF_VAR_region TF_VAR_certificate_arn TF_VAR_enable_bot \
    TF_VAR_image_tag TF_VAR_web_secret_keys TF_VAR_bot_secret_keys TF_VAR_secret_version_id
  TF_VAR_region=$(setting AWS_REGION)
  TF_VAR_certificate_arn=$(setting ACM_CERTIFICATE_ARN)
  # `down` needs a syntactically valid value even if the setting was since removed.
  : "${TF_VAR_certificate_arn:=arn:aws:acm:unset}"
  TF_VAR_enable_bot=$(setting ENABLE_BOT)
  TF_VAR_image_tag=$SHA
  # shellcheck disable=SC2046 # Setting names contain no spaces.
  TF_VAR_web_secret_keys=$(json_names $(present_keys "$WEB_KEYS"))
  TF_VAR_bot_secret_keys='[]'
  if bot_enabled; then
    # shellcheck disable=SC2046
    TF_VAR_bot_secret_keys=$(json_names $(present_keys "$BOT_KEYS"))
  fi
  # Keep the deployed version unless `up` has just written a new one.
  TF_VAR_secret_version_id=$(tf_output secret_version_id)
}

secret_keys() {
  if bot_enabled; then
    # shellcheck disable=SC2086
    printf '%s\n' $WEB_KEYS $BOT_KEYS | sort -u
  else
    printf '%s\n' "$WEB_KEYS"
  fi
}

push_image() { # name dockerfile
  local url registry
  url=$(tf output -json repository_urls | tr -d ' \n' | sed -n "s/.*\"$1\":\"\([^\"]*\)\".*/\1/p")
  [ -n "$url" ] || die "Terraform did not return the $1 image repository."
  # Tags are immutable, so an existing one is already this commit.
  if aws_cli ecr describe-images --repository-name "${url#*/}" --image-ids "imageTag=$SHA" >/dev/null 2>&1; then
    say "Image $1:${SHA:0:12} is already in ECR."
    return
  fi
  build_image "$url" "$2" --platform linux/amd64 --provenance=false
  registry=${url%%/*}
  aws_cli ecr get-login-password | docker login --username AWS --password-stdin "$registry" >/dev/null
  docker push "$url:$SHA"
}

write_secret() {
  local file
  need_work_dir
  file="$WORK_DIR/secret.json"
  (umask 077 && json_settings "$(secret_keys)" >"$file")
  TF_VAR_secret_version_id=$(aws_cli secretsmanager put-secret-value \
    --secret-id "$(tf_output secret_arn)" --secret-string "file://$file" \
    --query VersionId --output text)
  rm -f "$file"
  say "Wrote settings version $TF_VAR_secret_version_id to Secrets Manager."
}

# Fully stop the old bot before a rollout, so two are never connected to Discord.
stop_bot() {
  local cluster status tasks
  cluster=$(tf_output cluster)
  [ -n "$cluster" ] || return 0
  status=$(aws_cli ecs describe-services --cluster "$cluster" --services bot \
    --query 'services[0].status' --output text 2>/dev/null) || return 0
  [ "$status" = ACTIVE ] || return 0
  tasks=$(aws_cli ecs list-tasks --cluster "$cluster" --service-name bot --query 'taskArns' --output text)
  aws_cli ecs update-service --cluster "$cluster" --service bot --desired-count 0 >/dev/null
  if [ -n "$tasks" ] && [ "$tasks" != None ]; then
    say "Stopping the running bot first"
    # shellcheck disable=SC2086 # Whitespace-separated ARNs.
    aws_cli ecs wait tasks-stopped --cluster "$cluster" --tasks $tasks
  fi
}

# A failed rollout is rolled back by ECS and then looks healthy, so compare versions.
verify_rollout() {
  local service want have cluster failed=""
  cluster=$(tf_output cluster)
  for service in web bot; do
    if [ "$service" = bot ] && ! bot_enabled; then continue; fi
    want=$(tf output -json task_definitions | tr -d ' \n' | sed -n "s/.*\"$service\":\"\([^\"]*\)\".*/\1/p")
    have=$(aws_cli ecs describe-services --cluster "$cluster" --services "$service" \
      --query "services[0].deployments[?status=='PRIMARY'].taskDefinition | [0]" --output text)
    [ "$want" = "$have" ] || failed="$failed $service"
  done
  [ -z "$failed" ] || die "ECS rolled back:$failed. See CloudWatch log groups /drophunter/web and /drophunter/bot."
}

target_plan() {
  need_tools git
  tf_setup
  tf plan -input=false -lock=false
  say "Nothing has been changed."
}

target_up() {
  need_tools aws docker git
  tf_setup
  tf plan -input=false
  confirm aws "This creates or updates the resources above in AWS account $(aws_cli sts get-caller-identity --query Account --output text), $(setting AWS_REGION). They cost money until you run: infra/deploy aws down"

  # Phase 1: the empty secret and the image repositories.
  tf apply -input=false -auto-approve \
    -target=aws_ecr_repository.app -target=aws_ecr_lifecycle_policy.app \
    -target=aws_secretsmanager_secret.app
  # Phase 2: fill them.
  push_image web Dockerfile.web
  if bot_enabled; then push_image bot Dockerfile; fi
  write_secret
  # Phase 3: everything that depends on them.
  stop_bot
  tf apply -input=false -auto-approve || die "Deployment did not finish. If a bot was running, it is stopped; fix the error above and run up again."
  verify_rollout

  say "Running commit ${SHA:0:12}."
  say "Point $(setting DOMAIN) at $(tf_output alb_dns_name) (CNAME, or a Route 53 alias)."
}

target_down() {
  need_tools aws git
  tf_setup
  confirm aws "This destroys the DropHunter load balancer, services, images, logs, network and settings secret in AWS account $(aws_cli sts get-caller-identity --query Account --output text). The database is not touched."
  tf destroy -input=false -auto-approve
  say "The deleted settings secret stays recoverable for 7 days."
}

target_status() {
  local cluster
  need_tools aws git
  tf_setup
  cluster=$(tf_output cluster)
  if [ -z "$cluster" ]; then
    say "Nothing is deployed from this Terraform state."
    return
  fi
  # Listing first avoids asking about a bot service that does not exist.
  # shellcheck disable=SC2046 # Whitespace-separated ARNs.
  aws_cli ecs describe-services --cluster "$cluster" \
    --services $(aws_cli ecs list-services --cluster "$cluster" --query serviceArns --output text) \
    --query 'services[].{service:serviceName,running:runningCount,desired:desiredCount,task:taskDefinition}' --output table
  say "Load balancer: $(tf_output alb_dns_name)"
  probe "https://$(setting DOMAIN)/healthz"
}
