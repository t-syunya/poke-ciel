# Run once per named workspace with TF_VAR_environment matching that workspace.
# The provider is mocked: these plans must never contact Cloudflare.
mock_provider "cloudflare" {}

variables {
  account_id           = "0123456789abcdef0123456789abcdef"
  worker_bundle        = abspath("tests/fixtures/worker.js")
  worker_bundle_sha256 = filesha256("tests/fixtures/worker.js")
  assets_directory     = abspath("tests/fixtures/assets")
  origin               = "https://synthetic.example.test"
  oauth_client_ids = {
    discord = "synthetic-discord"
    google  = "synthetic-google"
  }
}

run "isolated_product" {
  command = plan
  assert {
    condition     = length(cloudflare_workers_cron_trigger.database_backup) == 0
    error_message = "Omitted policy must not create a backup schedule."
  }
  assert {
    condition     = cloudflare_workers_script.product.script_name == "poke-ciel-${var.environment}-product"
    error_message = "Worker must share the selected storage environment."
  }
  assert {
    condition     = tolist(cloudflare_workers_script.product.assets.config.run_worker_first) == tolist(["/api", "/api/*"])
    error_message = "API requests must reach Hono before SPA fallback."
  }
  assert {
    condition     = cloudflare_workers_script_subdomain.product.enabled == false && cloudflare_workers_script_subdomain.product.previews_enabled == false
    error_message = "Provisioning must not enable public preview routes."
  }
  assert {
    condition     = toset(cloudflare_workers_script.product.keep_bindings) == toset(["secret_text"]) && alltrue([for binding in cloudflare_workers_script.product.bindings : binding.type != "secret_text"])
    error_message = "Preserve separately provisioned secrets without accepting secret values."
  }
  assert {
    condition     = toset([for binding in cloudflare_workers_script.product.bindings : binding.name]) == toset(["DB", "DATA", "ASSETS", "ORIGIN", "DISCORD_CLIENT_ID", "GOOGLE_CLIENT_ID"])
    error_message = "Temporary storage and unscheduled backups must not be enabled implicitly."
  }
}

run "database_maintenance" {
  command = plan
  variables {
    database_maintenance = true
  }
  assert {
    condition     = one([for binding in cloudflare_workers_script.product.bindings : binding.text if binding.name == "DATABASE_MAINTENANCE"]) == "true"
    error_message = "Maintenance must block both API and scheduled database work."
  }
}

run "wrong_bundle_hash" {
  command = plan
  variables {
    worker_bundle_sha256 = "0000000000000000000000000000000000000000000000000000000000000000"
  }
  expect_failures = [cloudflare_workers_script.product]
}

run "explicit_database_backup" {
  command = plan
  variables {
    database_backup = { cron = "59 23 * * *", retention_ms = "9007199254740991", prune_expired = false }
  }
  assert {
    condition     = length(cloudflare_workers_cron_trigger.database_backup) == 1 && cloudflare_workers_cron_trigger.database_backup[0].schedules[0].cron == "59 23 * * *"
    error_message = "The reviewed daily backup schedule must reach the Worker."
  }
  assert {
    condition     = toset([for binding in cloudflare_workers_script.product.bindings : binding.name]) == toset(["DB", "DATA", "ASSETS", "ORIGIN", "DISCORD_CLIENT_ID", "GOOGLE_CLIENT_ID", "BACKUP", "DATABASE_BACKUP_CRON", "BACKUP_RETENTION_MS", "BACKUP_PRUNE_EXPIRED"])
    error_message = "The backup policy and dedicated bucket must be bound together."
  }
  assert {
    condition     = one([for binding in cloudflare_workers_script.product.bindings : binding.text if binding.name == "BACKUP_PRUNE_EXPIRED"]) == "false"
    error_message = "Backup scheduling must not implicitly enable generation pruning."
  }
}

run "invalid_backup_cron" {
  command = plan
  variables {
    database_backup = { cron = "60 0 * * *", retention_ms = "86400000", prune_expired = false }
  }
  expect_failures = [var.database_backup]
}

run "invalid_backup_retention" {
  command = plan
  variables {
    database_backup = { cron = "0 0 * * *", retention_ms = "9007199254740992", prune_expired = false }
  }
  expect_failures = [var.database_backup]
}

run "missing_pwa_files" {
  command = plan
  variables {
    assets_directory = abspath("tests/fixtures")
  }
  expect_failures = [var.assets_directory]
}

run "invalid_origin" {
  command = plan
  variables {
    origin = "https://synthetic.example.test/api"
  }
  expect_failures = [var.origin]
}

run "empty_oauth_id" {
  command = plan
  variables {
    oauth_client_ids = { discord = " ", google = "synthetic-google" }
  }
  expect_failures = [var.oauth_client_ids]
}

run "wrong_environment" {
  command = plan
  variables {
    environment = "shared"
  }
  expect_failures = [var.environment]
}

run "mismatched_workspace" {
  command = plan
  variables {
    environment = run.isolated_product.worker_bindings.environment == "development" ? "staging" : "development"
  }
  expect_failures = [terraform_data.environment_guard]
}
