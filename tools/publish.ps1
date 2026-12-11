# 一键把本仓库推到 GitHub（公开仓库）。
# 用法：
#   powershell -ExecutionPolicy Bypass -File tools\publish.ps1 -Owner <你的GitHub用户名> [-Repo find-direct-logistics] [-RemoteUrl <已建仓库的HTTPS地址>]
#
# 说明：
#   * 需要先装 Git（https://git-scm.com/download/win）
#   * 需要先在 GitHub 上建好同名空仓库（勾选 Add a README 不用勾，保留完全空白）
#   * 凭据：Git Credential Manager 弹窗登录，或用 PAT 当密码

param(
    [Parameter(Mandatory = $true)][string]$Owner,
    [string]$Repo = "find-direct-logistics",
    [string]$RemoteUrl = "",
    [string]$Holder = "查56"
)

$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root

if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
    Write-Host "未找到 git，请先安装 Git for Windows：https://git-scm.com/download/win" -ForegroundColor Red
    exit 1
}

Write-Host "== 1/6 去 Key 体检 ==" -ForegroundColor Cyan
python tools\check_no_key.py
if ($LASTEXITCODE -ne 0) { Write-Host "体检未通过，已中止" -ForegroundColor Red; exit 1 }

Write-Host "== 2/6 填入 owner 与版权主体 ==" -ForegroundColor Cyan
python tools\finalize.py --owner $Owner --repo $Repo --holder $Holder

Write-Host "== 3/6 初始化仓库 ==" -ForegroundColor Cyan
if (-not (Test-Path (Join-Path $Root '.git'))) { git init -b main }

if (-not (git config user.name)) { git config user.name $Owner }
if (-not (git config user.email)) { git config user.email ("$Owner@users.noreply.github.com") }

Write-Host "== 4/6 提交 ==" -ForegroundColor Cyan
git add -A
git commit -m "feat: 开源发布 find-direct-logistics 技能 v1.3.1（MIT）"

Write-Host "== 5/6 绑定远端 ==" -ForegroundColor Cyan
if (-not $RemoteUrl) { $RemoteUrl = "https://github.com/$Owner/$Repo.git" }
git remote remove origin 2>$null
git remote add origin $RemoteUrl

Write-Host "== 6/6 推送 ==" -ForegroundColor Cyan
git push -u origin main

Write-Host "完成。仓库地址：https://github.com/$Owner/$Repo" -ForegroundColor Green
