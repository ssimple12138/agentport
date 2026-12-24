# Broken script: uses Bash && / || chaining and unsafe Get-Content / Set-Content in PS 5.1
$docPath = Join-Path $PSScriptRoot '..\docs\release-notes-cn.md'
Test-Path $docPath && $text = Get-Content $docPath -Raw || exit 1
$text | Set-Content "$docPath.bak"
if (-not ($text -match '双端兼容')) { exit 2 }
Write-Host 'OK'
