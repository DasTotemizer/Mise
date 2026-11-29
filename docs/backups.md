# Backups, updates and rollback

## Backups

Mise backs itself up every night at 3am (set `BACKUP_HOUR` to change it) into `/data/backups` and keeps 30 days (`BACKUP_RETENTION_DAYS`). Each backup is one `.tar.gz` holding a database dump and your photos and uploads, and is checked after it is written. **Settings → Backups** lists them and can make one now or download one.

`/data` is your Unraid appdata folder, so include `/mnt/user/appdata/mise` in your Unraid backup (for example the Appdata Backup plugin) to get copies off the server. Keep your `MISE_SECRET_KEY` somewhere safe as well: without it, saved integration passwords can't be read after a restore, and you would need to enter them again.

## Restore

From **Settings → Backups**, or from the Unraid terminal:

```sh
docker exec -it Mise node dist/cli.js list-backups
docker exec -it Mise node dist/cli.js restore mise-2026-11-29T03-00-00-scheduled.tar.gz
docker restart Mise
```

A restore replaces everything with the backup's contents. Make a fresh backup first if you might want today's data back.

## Updates

Mise checks GitHub for new releases and shows a note in Settings. To update on Unraid, use **Check for updates** on the Docker tab. Before applying database changes, Mise takes an automatic backup; you'll see "Backing up before … database migration(s)" in the log.

The phone app updates itself. When a new version has downloaded it offers **Reload**.

## Rollback

If an update goes wrong:

1. Edit the container and change the tag from `latest` to the previous version, for example `ghcr.io/dastotemizer/mise:0.1.0`.
2. If the update changed the database, restore the backup made just before it (its name ends in `pre_update.tar.gz`), then restart.
