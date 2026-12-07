# Copies the VPS database backups to this laptop (off-server copy). Run any time, or schedule it daily.
# Usage: powershell -ExecutionPolicy Bypass -File pull-backups.ps1
$dest = Join-Path $env:USERPROFILE 'Documents\ArogyaBharti-Backups'
New-Item -ItemType Directory -Force $dest | Out-Null
scp -i "$env:USERPROFILE\.ssh\argoya_vps" -o BatchMode=yes -o StrictHostKeyChecking=accept-new "root@200.141.9.9:/var/backups/medismart/*.dump" $dest
Get-ChildItem $dest -Filter *.dump | Where-Object { $_.LastWriteTime -lt (Get-Date).AddDays(-90) } | Remove-Item
Write-Host "Backups in $dest :"; Get-ChildItem $dest -Filter *.dump | Sort-Object Name | Select-Object -Last 5 Name, Length
