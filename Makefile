.PHONY: check check-browser

check:
	@for file in README.md AGENTS.md docs/overview.md docs/architecture.md docs/automation.md templates/spec.md templates/task.md docs/DECISIONS.md docs/REQUIREMENTS.md docs/PHASE00.md docs/P00-01.md docs/ROADMAP.md; do \
		test -s "$$file" || { echo "Missing or empty document: $$file" >&2; exit 1; }; \
	done
	git diff --check
	git diff --cached --check
	@if git rev-parse --verify -q HEAD >/dev/null; then git show --format= --check HEAD; fi
	@if [ -n "$$LOOPER_RECHECK_BASE" ] && [ -z "$$CI" ] && [ "$$(node scripts/automation/check-scope.mjs local)" = records ]; then \
		git diff --check "$$LOOPER_RECHECK_BASE" && echo "作業記録のみの再検証が完了しました"; \
	else $(MAKE) -j3 check-suite; fi

.PHONY: check-suite check-unit check-static check-contracts
check-suite: check-unit check-static check-contracts

check-unit:
	node --run test

check-static:
	node --run lint
	node --run typecheck
	node --run build

check-contracts:
	node --run check:inference
	node --run check:storage
	node --run check:sync
	node --run check:domain
	node --run check:master
	node --run check:hp
	node --run check:planning
	node --run check:infra
	node --run check:capacity
	node --run check:automation

check-browser: check
	node --run test:e2e

BACKLOG_VERSION := 1.57.4

.PHONY: install-backlog init-backlog
install-backlog:
	npm install --global backlog.md@$(BACKLOG_VERSION)

init-backlog:
	@test "$$(backlog --version)" = "$(BACKLOG_VERSION)" || { echo "Run make install-backlog" >&2; exit 1; }
	@name=$$(backlog config get projectName) || exit 1; \
	if [ "$$name" = "__PROJECT_TEMPLATE__" ]; then \
		backlog config set projectName "$$(basename "$$(pwd)")"; \
	fi
