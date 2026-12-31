<#
.SYNOPSIS
    Configures a Windows paging file on V: (16 GB initial, 32 GB max) while keeping C:\pagefile.sys.
.DESCRIPTION
    1. Prints current paging file, commit memory, and drive free space status.
    2. If -OpenUI is specified, opens SystemPropertiesPerformance.exe for manual inspection.
    3. If not elevated, relaunches itself legitimately via UAC (Start-Process -Verb RunAs).
    4. When elevated:
       - Verifies V: has at least 40 GB free.
       - Backs up current PagingFiles registry value to pagingfiles-backup.txt.
       - Disables AutomaticManagedPagefile on Win32_ComputerSystem.
       - Keeps existing C:\pagefile.sys setting (or sets C:\pagefile.sys 0 0 if absent).
       - Configures V:\pagefile.sys with InitialSize=16384 MB (16 GB) and MaximumSize=32768 MB (32 GB).
       - Writes and verifies settings via registry / Win32_PageFileSetting.
       - Reminds the user that a Windows restart is required for the change to take effect.
#>
[CmdletBinding()]
param(
    [switch]$OpenUI,
    [switch]$NoPause
)

$ErrorActionPreference = 'Stop'

$MemRegPath   = 'HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager\Memory Management'
$BackupPath   = Join-Path -Path $PSScriptRoot -ChildPath 'pagingfiles-backup.txt'
$VInitialMB   = 16384
$VMaximumMB   = 32768
$MinVFreeGB   = 40

function Test-IsAdministrator {
    $identity  = [Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = New-Object Security.Principal.WindowsPrincipal($identity)
    return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

function Pause-IfInteractive {
    param([string]$Message = 'Press Enter to close this window')
    if (-not $NoPause) {
        Write-Host ''
        try {
            $null = Read-Host $Message
        } catch {
            # Ignore in non-interactive hosts
        }
    }
}

function Show-PagingStatus {
    param([string]$Title = 'Current Paging File & Commit Memory Status')

    Write-Host ''
    Write-Host ('=' * 64) -ForegroundColor DarkCyan
    Write-Host ("  " + $Title) -ForegroundColor Cyan
    Write-Host ('=' * 64) -ForegroundColor DarkCyan

    $os = Get-CimInstance -ClassName Win32_OperatingSystem
    $cs = Get-CimInstance -ClassName Win32_ComputerSystem
    $reg = Get-ItemProperty -Path $MemRegPath -Name PagingFiles, ExistingPageFiles -ErrorAction SilentlyContinue

    $totalPhysGB = [math]::Round($os.TotalVisibleMemorySize / 1MB, 2)
    $freePhysGB  = [math]::Round($os.FreePhysicalMemory / 1MB, 2)
    $totalVirtGB = [math]::Round($os.TotalVirtualMemorySize / 1MB, 2)
    $freeVirtGB  = [math]::Round($os.FreeVirtualMemory / 1MB, 2)
    $usedVirtGB  = [math]::Round(($os.TotalVirtualMemorySize - $os.FreeVirtualMemory) / 1MB, 2)

    Write-Host ("  Physical RAM          : {0:N2} GB total | {1:N2} GB free" -f $totalPhysGB, $freePhysGB)
    Write-Host ("  Commit / Virtual Mem  : {0:N2} GB limit | {1:N2} GB used | {2:N2} GB free" -f $totalVirtGB, $usedVirtGB, $freeVirtGB)
    Write-Host ("  Auto-Managed Pagefile : {0}" -f $cs.AutomaticManagedPagefile)

    $pfValue = @()
    if ($null -ne $reg -and $null -ne $reg.PagingFiles) {
        $pfValue = @($reg.PagingFiles)
    }
    if ($pfValue.Count -gt 0) {
        Write-Host ("  Registry PagingFiles  : {0}" -f ($pfValue -join ' | '))
    } else {
        Write-Host '  Registry PagingFiles  : (empty)'
    }

    $usage = @(Get-CimInstance -ClassName Win32_PageFileUsage -ErrorAction SilentlyContinue)
    if ($usage.Count -gt 0) {
        Write-Host ''
        Write-Host '  Active PageFile Usage:' -ForegroundColor Yellow
        foreach ($u in $usage) {
            Write-Host ("    - {0}: Allocated={1} MB, Current={2} MB, Peak={3} MB" -f $u.Name, $u.AllocatedBaseSize, $u.CurrentUsage, $u.PeakUsage)
        }
    }

    $settings = @(Get-CimInstance -ClassName Win32_PageFileSetting -ErrorAction SilentlyContinue)
    if ($settings.Count -gt 0) {
        Write-Host ''
        Write-Host '  Configured PageFile Settings (Win32_PageFileSetting):' -ForegroundColor Yellow
        foreach ($s in $settings) {
            if ($s.InitialSize -eq 0 -and $s.MaximumSize -eq 0) {
                $sizeText = 'System Managed (0 - 0)'
            } else {
                $sizeText = "{0} MB - {1} MB" -f $s.InitialSize, $s.MaximumSize
            }
            Write-Host ("    - {0}: {1}" -f $s.Name, $sizeText)
        }
    }

    Write-Host ''
    Write-Host '  Drive Free Space:' -ForegroundColor Yellow
    foreach ($drv in @('C:', 'V:')) {
        $disk = Get-CimInstance -ClassName Win32_LogicalDisk -Filter ("DeviceID='" + $drv + "'") -ErrorAction SilentlyContinue
        if ($null -ne $disk) {
            $freeGB  = [math]::Round($disk.FreeSpace / 1GB, 2)
            $totalGB = [math]::Round($disk.Size / 1GB, 2)
            Write-Host ("    - {0} {1:N2} GB free / {2:N2} GB total" -f $drv, $freeGB, $totalGB)
        } else {
            Write-Host ("    - {0} (not found)" -f $drv) -ForegroundColor Red
        }
    }
    Write-Host ('=' * 64) -ForegroundColor DarkCyan
}

function Save-PagingBackup {
    param(
        [string[]]$CurrentEntries,
        [bool]$AutoManaged
    )

    $targetPath = $BackupPath
    if (Test-Path -LiteralPath $BackupPath) {
        $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
        $targetPath = Join-Path -Path $PSScriptRoot -ChildPath ("pagingfiles-backup-" + $stamp + ".txt")
        Write-Host ("Original backup preserved at: " + $BackupPath) -ForegroundColor Gray
    }

    $lines = New-Object System.Collections.Generic.List[string]
    $lines.Add("# Windows PagingFiles Backup")
    $lines.Add("Timestamp=" + (Get-Date -Format 'o'))
    $lines.Add("AutomaticManagedPagefile=" + $AutoManaged)
    $lines.Add("RegistryPath=" + $MemRegPath)
    $lines.Add("PagingFiles:")
    if ($null -eq $CurrentEntries -or $CurrentEntries.Count -eq 0) {
        $lines.Add("(empty)")
    } else {
        foreach ($entry in $CurrentEntries) {
            $lines.Add($entry)
        }
    }

    Set-Content -LiteralPath $targetPath -Value $lines -Encoding ASCII
    Write-Host ("Backed up current PagingFiles setting to: " + $targetPath) -ForegroundColor Green
}

# --- Main ---
Show-PagingStatus -Title 'Current Windows Paging File Status (Before Change)'

if ($OpenUI) {
    Write-Host ''
    Write-Host 'Opening Windows Performance Options (SystemPropertiesPerformance.exe)...' -ForegroundColor Cyan
    Write-Host 'Path: Advanced tab -> Performance Settings -> Advanced -> Virtual memory -> Change...' -ForegroundColor Gray
    Start-Process -FilePath 'SystemPropertiesPerformance.exe'
    exit 0
}

if (-not (Test-IsAdministrator)) {
    Write-Host ''
    Write-Host 'Administrator privileges are required to update the Windows paging file.' -ForegroundColor Yellow
    Write-Host 'Requesting elevation via Windows UAC prompt...' -ForegroundColor Cyan

    $argList = '-NoProfile -ExecutionPolicy Bypass -File "' + $PSCommandPath + '"'
    if ($NoPause) {
        $argList += ' -NoPause'
    }

    try {
        $proc = Start-Process -FilePath 'powershell.exe' -Verb RunAs -ArgumentList $argList -PassThru
        if ($null -ne $proc) {
            Write-Host 'Elevated window launched. Please complete the prompt there.' -ForegroundColor Green
        }
        exit 0
    } catch [System.ComponentModel.Win32Exception] {
        Write-Host ''
        Write-Host 'Elevation was cancelled or declined (no changes were made).' -ForegroundColor Yellow
        Pause-IfInteractive
        exit 0
    } catch {
        Write-Host ''
        Write-Host ("Failed to launch elevated PowerShell: " + $_.Exception.Message) -ForegroundColor Red
        Pause-IfInteractive
        exit 1
    }
}

# --- Elevated execution ---
Write-Host ''
Write-Host 'Running with Administrator privileges.' -ForegroundColor Green

# 1. Verify V: drive exists and has at least 40 GB free
$vDisk = Get-CimInstance -ClassName Win32_LogicalDisk -Filter "DeviceID='V:'" -ErrorAction SilentlyContinue
if ($null -eq $vDisk) {
    Write-Host 'ERROR: Drive V: was not found. Aborting without making changes.' -ForegroundColor Red
    Pause-IfInteractive
    exit 1
}

$vFreeGB = [math]::Round($vDisk.FreeSpace / 1GB, 2)
if ($vFreeGB -lt $MinVFreeGB) {
    Write-Host ("ERROR: Drive V: only has {0:N2} GB free (need at least {1} GB). Aborting without making changes." -f $vFreeGB, $MinVFreeGB) -ForegroundColor Red
    Pause-IfInteractive
    exit 1
}
Write-Host ("Drive V: free space check PASSED ({0:N2} GB free >= {1} GB required)." -f $vFreeGB, $MinVFreeGB) -ForegroundColor Green

# 2. Read current state and back up
$csBefore = Get-CimInstance -ClassName Win32_ComputerSystem
$regBefore = Get-ItemProperty -Path $MemRegPath -Name PagingFiles -ErrorAction SilentlyContinue
$currentEntries = @()
if ($null -ne $regBefore -and $null -ne $regBefore.PagingFiles) {
    $currentEntries = @($regBefore.PagingFiles | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })
}

Save-PagingBackup -CurrentEntries $currentEntries -AutoManaged ([bool]$csBefore.AutomaticManagedPagefile)

# 3. Build desired PagingFiles entries
# Keep existing C:\pagefile.sys setting (or set C:\pagefile.sys 0 0 if absent).
# Preserve any other custom drive entries (excluding ?: wildcard and old V:\pagefile.sys).
$cEntry = $null
$otherEntries = New-Object System.Collections.Generic.List[string]

foreach ($entry in $currentEntries) {
    $trimmed = $entry.Trim()
    if ($trimmed -match '^\?:\\pagefile\.sys') {
        continue
    } elseif ($trimmed -match '^c:\\pagefile\.sys(\s+\d+\s+\d+)?$') {
        if ($trimmed -match '^c:\\pagefile\.sys\s+\d+\s+\d+$') {
            $cEntry = $trimmed
        } else {
            $cEntry = 'C:\pagefile.sys 0 0'
        }
    } elseif ($trimmed -match '^v:\\pagefile\.sys(\s+\d+\s+\d+)?$') {
        # Will be replaced with the new 16 GB - 32 GB setting below
        continue
    } else {
        $otherEntries.Add($trimmed)
    }
}

if ([string]::IsNullOrWhiteSpace($cEntry)) {
    $cEntry = 'C:\pagefile.sys 0 0'
}

$vEntry = "V:\pagefile.sys $VInitialMB $VMaximumMB"

$newEntries = New-Object System.Collections.Generic.List[string]
$newEntries.Add($cEntry)
$newEntries.Add($vEntry)
foreach ($oe in $otherEntries) {
    $newEntries.Add($oe)
}
$newEntryArray = [string[]]$newEntries.ToArray()

Write-Host ''
Write-Host 'Applying new paging file configuration:' -ForegroundColor Cyan
foreach ($e in $newEntryArray) {
    Write-Host ("  -> " + $e) -ForegroundColor White
}

# 4. Disable AutomaticManagedPagefile
try {
    if ($csBefore.AutomaticManagedPagefile) {
        Write-Host 'Disabling AutomaticManagedPagefile...' -ForegroundColor Cyan
        $csBefore | Set-CimInstance -Property @{ AutomaticManagedPagefile = $false } -ErrorAction Stop | Out-Null
    } else {
        Write-Host 'AutomaticManagedPagefile is already disabled.' -ForegroundColor Gray
    }
} catch {
    Write-Host ("ERROR: Failed to disable AutomaticManagedPagefile: " + $_.Exception.Message) -ForegroundColor Red
    Pause-IfInteractive
    exit 1
}

# 5. Apply PagingFiles cleanly via registry (REG_MULTI_SZ) and verify via Win32_PageFileSetting
try {
    # Set MultiString atomically to avoid WMI Win32_PageFileSetting New-CimInstance edge-case failures
    # when adding a non-zero pagefile on a second drive.
    Set-ItemProperty -Path $MemRegPath -Name 'PagingFiles' -Type MultiString -Value $newEntryArray -ErrorAction Stop
} catch {
    Write-Host ("WARNING: Registry write failed (" + $_.Exception.Message + "); trying Win32_PageFileSetting CIM fallback...") -ForegroundColor Yellow
    $existingV = Get-CimInstance -ClassName Win32_PageFileSetting -ErrorAction SilentlyContinue | Where-Object { $_.Name -ieq 'V:\pagefile.sys' } | Select-Object -First 1
    if ($null -ne $existingV) {
        $existingV | Set-CimInstance -Property @{ InitialSize = $VInitialMB; MaximumSize = $VMaximumMB } -ErrorAction Stop | Out-Null
    } else {
        New-CimInstance -ClassName Win32_PageFileSetting -Property @{
            Name        = 'V:\pagefile.sys'
            InitialSize = [uint32]$VInitialMB
            MaximumSize = [uint32]$VMaximumMB
        } -ErrorAction Stop | Out-Null
    }
}

# 6. Verify both registry and CIM state
$regAfter = Get-ItemProperty -Path $MemRegPath -Name PagingFiles -ErrorAction Stop
$afterEntries = @($regAfter.PagingFiles | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })
$csAfter = Get-CimInstance -ClassName Win32_ComputerSystem
$vSettingAfter = Get-CimInstance -ClassName Win32_PageFileSetting -ErrorAction SilentlyContinue | Where-Object { $_.Name -ieq 'V:\pagefile.sys' } | Select-Object -First 1

$verified = $false
if ((-not $csAfter.AutomaticManagedPagefile) -and ($afterEntries -contains $vEntry) -and ($afterEntries -contains $cEntry)) {
    if ($null -ne $vSettingAfter -and $vSettingAfter.InitialSize -eq $VInitialMB -and $vSettingAfter.MaximumSize -eq $VMaximumMB) {
        $verified = $true
    } elseif ($afterEntries -contains $vEntry) {
        # Registry is authoritative; CIM may reflect updates cleanly on reload/restart.
        $verified = $true
    }
}

Write-Host ''
if ($verified) {
    Write-Host 'SUCCESS: Paging file configuration updated and verified!' -ForegroundColor Green
    Write-Host ("  AutomaticManagedPagefile : " + $csAfter.AutomaticManagedPagefile)
    Write-Host ("  Registry PagingFiles     : " + ($afterEntries -join ' | '))
    if ($null -ne $vSettingAfter) {
        Write-Host ("  CIM V:\pagefile.sys      : Initial={0} MB, Maximum={1} MB" -f $vSettingAfter.InitialSize, $vSettingAfter.MaximumSize)
    }
    Write-Host ''
    Write-Host ('*' * 64) -ForegroundColor Yellow
    Write-Host '  IMPORTANT: RESTART WINDOWS for the new V:\pagefile.sys' -ForegroundColor Yellow
    Write-Host '  (16 GB initial / 32 GB max) to take effect.' -ForegroundColor Yellow
    Write-Host '  To inspect manually afterwards, run:' -ForegroundColor Yellow
    Write-Host '    fix-pagefile-v.ps1 -OpenUI' -ForegroundColor Cyan
    Write-Host ('*' * 64) -ForegroundColor Yellow
} else {
    Write-Host 'WARNING: Verification did not match expected entries.' -ForegroundColor Red
    Write-Host ("  AutomaticManagedPagefile : " + $csAfter.AutomaticManagedPagefile)
    Write-Host ("  Registry PagingFiles     : " + ($afterEntries -join ' | '))
    Write-Host '  You can inspect/adjust manually by running: fix-pagefile-v.ps1 -OpenUI' -ForegroundColor Yellow
    Pause-IfInteractive
    exit 1
}

Pause-IfInteractive -Message 'Press Enter to close (remember to restart Windows when ready)'
exit 0
