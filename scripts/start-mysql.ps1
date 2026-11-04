param(
  [string]$EnvFile = (Join-Path $PSScriptRoot '..\.env'),
  [string]$ContainerName = 'campus-management-mysql'
)

if (-not (Test-Path -LiteralPath $EnvFile)) { throw "Backend .env not found: $EnvFile" }
Get-Content -LiteralPath $EnvFile | ForEach-Object {
  $line = $_.Trim()
  if ($line -and -not $line.StartsWith('#') -and $line.Contains('=')) {
    $key, $value = $line.Split('=', 2)
    Set-Variable -Name "env_$($key.Trim())" -Value $value.Trim().Trim('"')
  }
}

$version = if ($env_MYSQL_VERSION) { $env_MYSQL_VERSION } else { '8.4' }
$database = if ($env_DB_NAME) { $env_DB_NAME } else { 'campus_management' }
$user = if ($env_DB_USER) { $env_DB_USER } else { 'root' }
$password = if ($env_DB_PASSWORD) { $env_DB_PASSWORD } else { '' }
$rootPassword = if ($env_MYSQL_ROOT_PASSWORD) { $env_MYSQL_ROOT_PASSWORD } else { $password }
$hostPort = if ($env_MYSQL_HOST_PORT) { $env_MYSQL_HOST_PORT } else { '3307' }

if (-not (Get-Command docker -ErrorAction SilentlyContinue)) { throw 'Docker CLI is required.' }
docker volume create campus-management-mysql-data | Out-Null
$existing = docker ps -a --filter "name=^/$ContainerName$" --format '{{.Names}}'
if ($existing -eq $ContainerName) {
  docker start $ContainerName | Out-Null
} else {
  $args = @('run','-d','--name',$ContainerName,'--restart','unless-stopped','-p',"${hostPort}:3306",'-v','campus-management-mysql-data:/var/lib/mysql','-e',"MYSQL_DATABASE=$database",'-e',"MYSQL_USER=$user",'-e',"MYSQL_PASSWORD=$password",'-e',"MYSQL_ROOT_PASSWORD=$rootPassword",'mysql:'+$version)
  docker @args | Out-Null
}

Write-Host "Waiting for MySQL in $ContainerName..."
for ($i = 0; $i -lt 30; $i++) {
  $health = docker exec $ContainerName mysqladmin ping -h 127.0.0.1 -uroot "-p$rootPassword" 2>$null
  if ($LASTEXITCODE -eq 0) { Write-Host 'MySQL is ready.'; exit 0 }
  Start-Sleep -Seconds 2
}
throw 'MySQL did not become ready within 60 seconds.'
