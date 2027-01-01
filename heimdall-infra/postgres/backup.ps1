<#
.SYNOPSIS
  Backup dos bancos PostgreSQL isolados do Heimdall (`zitadel` e `heimdall`).
.EXAMPLE
  .\postgres\backup.ps1 -BackupDir .\backups -RetentionDays 14
#>
param(
  [string]$ContainerName = "heimdall-postgres",
  [string]$BackupDir = ".\backups",
  [int]$RetentionDays = 14
)

$ErrorActionPreference = "Stop"
New-Item -ItemType Directory -Force -Path $BackupDir | Out-Null
$timestamp = Get-Date -Format "yyyyMMdd-HHmmss"

foreach ($db in @("zitadel", "heimdall")) {
  $outFile = Join-Path $BackupDir "${db}_${timestamp}.sql"
  Write-Host "[BACKUP] Dumping database '$db' to $outFile..."
  docker exec $ContainerName pg_dump -U postgres -d $db --clean --if-exists > $outFile
  if ($LASTEXITCODE -ne 0) {
    throw "pg_dump failed for database $db"
  }
  Compress-Archive -Path $outFile -DestinationPath "${outFile}.zip" -Force
  Remove-Item $outFile -Force
  Write-Host "[OK] Created ${outFile}.zip"
}

# Retention cleanup
$cutoff = (Get-Date).AddDays(-$RetentionDays)
Get-ChildItem -Path $BackupDir -Filter "*.sql.zip" | Where-Object { $_.LastWriteTime -lt $cutoff } | ForEach-Object {
  Remove-Item $_.FullName -Force
  Write-Host "[CLEANUP] Removed expired backup $($_.Name)"
}
