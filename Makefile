# Morsewell operational helpers.
#
# Every target delegates to a script in scripts/. The scripts are the source of
# truth, so `make` is never required to operate a deployment.

SHELL := /bin/bash
.SHELLFLAGS := -eu -o pipefail -c
.DEFAULT_GOAL := help

SCRIPTS := scripts

DRY_RUN ?= 0
YES ?= 0
KEEP ?=
FILE ?=
REF ?=
TO ?=
TIMEOUT ?=
unexport FILE REF KEEP TIMEOUT TO

_DRY := $(if $(filter 1 true yes,$(DRY_RUN)),--dry-run,)
_YES := $(if $(filter 1 true yes,$(YES)),--yes,)
shell_quote = '$(subst ','"'"',$(1))'
_KEEP := $(if $(value KEEP),--keep $(call shell_quote,$(value KEEP)),)
_FILE := $(if $(value FILE),--file $(call shell_quote,$(value FILE)),)
_REF := $(if $(value REF),--ref $(call shell_quote,$(value REF)),)
_TO := $(if $(value TO),--to $(call shell_quote,$(value TO)),)
_TIMEOUT := $(if $(value TIMEOUT),--timeout $(call shell_quote,$(value TIMEOUT)),)

.PHONY: help check tune deploy update rollback backup restore recover status

help:
	@printf '%s\n' \
	  'Morsewell deployment helpers' \
	  '' \
	  'Usage: make <target> [VAR=value]' \
	  '' \
	  'Targets:' \
	  '  help                     show this help (the default target)' \
	  '  check                    validate .env and report every problem at once' \
	  '  tune                     preview PostgreSQL settings and shared-memory capacity' \
	  '  deploy                   build and start a new stack, then verify it' \
	  '  update                   back up, migrate, rebuild and verify a running stack' \
	  '  rollback                 return to a previous revision when the schema is compatible' \
	  '  backup                   write and verify a PostgreSQL backup' \
	  '  restore                  restore into a separate database and switch to it' \
	  '  recover                  reconcile an interrupted operation' \
	  '  status                   health, schema, release and backup state' \
	  '' \
	  'Variables:' \
	  '  DRY_RUN=1                print the commands that would run, change nothing' \
	  '  YES=1                    do not prompt for confirmations' \
	  '  KEEP=N                   rotating backup retention (default 14)' \
	  '  FILE=path                backup archive to restore (default: newest)' \
	  '  REF=revision             git revision to update to' \
	  '  TO=revision              git revision to roll back to' \
	  '  TIMEOUT=seconds          service wait budget (default 240)' \
	  '' \
	  'Schema management is explicit: scripts/migrate.sh status|up|adopt|roles|verify'

check:
	@$(SCRIPTS)/check-env.sh

tune:
	@$(SCRIPTS)/tune.sh

deploy:
	@$(SCRIPTS)/deploy.sh $(_DRY) $(_YES) $(_TIMEOUT)

update:
	@$(SCRIPTS)/update.sh $(_DRY) $(_YES) $(_TIMEOUT) $(_REF)

rollback:
	@$(SCRIPTS)/rollback.sh $(_DRY) $(_YES) $(_TIMEOUT) $(_TO)

backup:
	@$(SCRIPTS)/backup.sh $(_DRY) $(_KEEP)

restore:
	@$(SCRIPTS)/restore.sh $(_DRY) $(_YES) $(_FILE)

recover:
	@$(SCRIPTS)/recover.sh

status:
	@$(SCRIPTS)/status.sh
