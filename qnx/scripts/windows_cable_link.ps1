<#
Guardian direct-Ethernet link, laptop side (Windows). Run from an elevated PowerShell:

  powershell -ExecutionPolicy Bypass -File qnx\scripts\windows_cable_link.ps1            # apply
  powershell -ExecutionPolicy Bypass -File qnx\scripts\windows_cable_link.ps1 -Dry       # show only, no changes, no admin needed
  powershell -ExecutionPolicy Bypass -File qnx\scripts\windows_cable_link.ps1 -Remove    # undo the fallback

What it does (all additive; DHCP at home keeps working):
 1. DHCP "Alternate configuration" on the Ethernet adapter = 10.47.0.1 / 255.255.255.0, no gateway.
    Windows tries DHCP first (home router) and only uses 10.47.0.1 when no DHCP server answers
    (the Pi cable), after the DHCP timeout (about a minute).
 2. The inbound firewall rules "Guardian Pi UDP" (UDP 47470) and "Guardian Pi ICMPv4 echo"
    (ping) accept the Pi at both 192.168.1.43 (Wi-Fi) and 10.47.0.2 (cable).
 Registry backups go to -BackupDir. Result log: -Log.
#>
param(
  [string]$Adapter = "Ethernet 3",
  [string]$LaptopIp = "10.47.0.1",
  [string]$Mask = "255.255.255.0",
  [string[]]$PiIps = @("192.168.1.43", "10.47.0.2"),
  [string]$BackupDir = "$PSScriptRoot\cable_link_backup",
  [string]$Log = "$PSScriptRoot\cable_link_result.txt",
  [switch]$Dry,
  [switch]$Remove
)
$ErrorActionPreference = "Stop"
$out = New-Object System.Collections.Generic.List[string]
function Say($m) { $out.Add($m); Write-Host $m }

# One DHCP option record: code, 0, length, 0, 0x7FFFFFFF (all LE int32), then the data bytes.
function New-Rec([int]$Code, [byte[]]$Data) {
  $b = New-Object System.Collections.Generic.List[byte]
  foreach ($v in @($Code, 0, $Data.Length, 0, 0x7FFFFFFF)) { $b.AddRange([BitConverter]::GetBytes([int]$v)) }
  $b.AddRange($Data)
  return $b.ToArray()
}
function New-AltOptions([string]$Ip, [string]$Mask) {
  $r = New-Object System.Collections.Generic.List[byte]
  $r.AddRange([byte[]](New-Rec 50 ([Net.IPAddress]::Parse($Ip).GetAddressBytes())))   # option 50: address
  $r.AddRange([byte[]](New-Rec 1  ([Net.IPAddress]::Parse($Mask).GetAddressBytes()))) # option 1: subnet mask
  return $r.ToArray()
}

try {
  $isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
  $nic = Get-NetAdapter -Name $Adapter
  $guid = $nic.InterfaceGuid
  $ifKey = "HKLM:\SYSTEM\CurrentControlSet\Services\Tcpip\Parameters\Interfaces\$guid"
  $cfgRoot = "HKLM:\SYSTEM\CurrentControlSet\Services\Dhcp\Configurations"
  $altName = "Alternate_$guid"
  $altKey = "$cfgRoot\$altName"
  $opt = New-AltOptions $LaptopIp $Mask
  Say ("Adapter {0} guid {1} admin={2} dry={3} remove={4}" -f $Adapter, $guid, $isAdmin, [bool]$Dry, [bool]$Remove)
  Say ("Options bytes ({0}): {1}" -f $opt.Length, (($opt | ForEach-Object { $_.ToString("X2") }) -join ""))

  if (-not $Dry -and -not $isAdmin) { throw "Run as Administrator (or use -Dry)." }

  if (-not $Dry) {
    New-Item -ItemType Directory -Force -Path $BackupDir | Out-Null
    $stamp = Get-Date -Format "yyyyMMdd-HHmmss"
    reg export "HKLM\SYSTEM\CurrentControlSet\Services\Tcpip\Parameters\Interfaces\$guid" "$BackupDir\tcpip-if-$stamp.reg" /y | Out-Null
    reg export "HKLM\SYSTEM\CurrentControlSet\Services\Dhcp\Configurations" "$BackupDir\dhcp-configurations-$stamp.reg" /y | Out-Null
    Get-NetFirewallRule -DisplayName "Guardian Pi*" | ForEach-Object {
      $a = Get-NetFirewallAddressFilter -AssociatedNetFirewallRule $_
      "{0} | RemoteAddress={1}" -f $_.DisplayName, ($a.RemoteAddress -join ",")
    } | Set-Content "$BackupDir\firewall-before-$stamp.txt"
    Say "Backups written to $BackupDir ($stamp)"
  }

  if ($Remove) {
    if (-not $Dry) {
      Set-ItemProperty -Path $ifKey -Name ActiveConfigurations -Type MultiString -Value @()
      if (Test-Path $altKey) { Remove-Item $altKey -Recurse -Force }
      Say "Alternate configuration removed (adapter returns to automatic private addressing)."
    }
  } else {
    if (-not $Dry) {
      if (-not (Test-Path $altKey)) { New-Item -Path $altKey -Force | Out-Null }
      Set-ItemProperty -Path $altKey -Name Options -Type Binary -Value $opt
      Set-ItemProperty -Path $ifKey -Name ActiveConfigurations -Type MultiString -Value @($altName)
      Say "Alternate configuration set: $LaptopIp / $Mask, no gateway."
    }
  }

  # Firewall rules: allow the Pi at every address in -PiIps.
  foreach ($name in @("Guardian Pi UDP", "Guardian Pi ICMPv4 echo")) {
    $r = Get-NetFirewallRule -DisplayName $name -ErrorAction SilentlyContinue
    if (-not $r) { Say "WARNING firewall rule '$name' not found"; continue }
    if (-not $Dry -and -not $Remove) { Set-NetFirewallRule -DisplayName $name -RemoteAddress $PiIps }
    if (-not $Dry -and $Remove) { Set-NetFirewallRule -DisplayName $name -RemoteAddress "192.168.1.43" }
  }

  # Verify
  $cur = (Get-ItemProperty $ifKey).ActiveConfigurations
  Say ("ActiveConfigurations = [{0}]" -f ($cur -join ","))
  if (Test-Path $altKey) {
    $o = (Get-ItemProperty $altKey).Options
    Say ("Alternate Options = {0}" -f (($o | ForEach-Object { $_.ToString("X2") }) -join ""))
    Say ("  decoded: ip={0} mask={1}" -f ([Net.IPAddress]::new([byte[]]$o[20..23])), ([Net.IPAddress]::new([byte[]]$o[44..47])))
  } else { Say "No Alternate key present." }
  foreach ($name in @("Guardian Pi UDP", "Guardian Pi ICMPv4 echo")) {
    $r = Get-NetFirewallRule -DisplayName $name -ErrorAction SilentlyContinue
    if ($r) {
      $a = Get-NetFirewallAddressFilter -AssociatedNetFirewallRule $r
      $p = Get-NetFirewallPortFilter -AssociatedNetFirewallRule $r
      Say ("{0}: enabled={1} dir={2} action={3} proto={4} lport={5} remote={6} profile={7}" -f $name, $r.Enabled, $r.Direction, $r.Action, $p.Protocol, $p.LocalPort, ($a.RemoteAddress -join ","), $r.Profile)
    }
  }
  Say ("Current IPv4 on {0}: {1}" -f $Adapter, ((Get-NetIPAddress -InterfaceAlias $Adapter -AddressFamily IPv4 -ErrorAction SilentlyContinue).IPAddress -join ","))
  Say "DONE"
} catch {
  Say ("ERROR: " + $_.Exception.Message)
} finally {
  $out | Set-Content -Encoding ascii $Log
}