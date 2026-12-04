# Update and rollback

`bash update.sh --all --dry-run` previews the selected pinned phases. Inspect upstream changes, manifests and the lockfile before pulling a new installer version. Updates do not select package `latest` or change a runtime pin automatically.

`bash uninstall.sh --yes` restores backed-up profile files when the current bytes match a managed checkpoint. Files edited after installation are reported and preserved. Close Pi before changing the profile, and use one installer process at a time. To resolve a conflict, copy the edited file elsewhere and reconcile against the private backup under the state directory. Do not delete the managed ledger before restoration. Node runtime, Git object cache, sandbox, training venvs and data are left in place; review them manually before removing anything. APT dependencies are not removed.
