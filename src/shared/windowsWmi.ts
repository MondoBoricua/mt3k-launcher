// Windows PowerShell 5.1: CIM can fail to initialize even when legacy WMI works.
export const WIN32_QUERY_FALLBACK = String.raw`
function Get-Mt3kWin32Rows {
  [CmdletBinding()]
  param([string]$ClassName, [string]$Filter)
  $query = @{ ClassName = $ClassName; ErrorAction = 'Stop' }
  if ($PSBoundParameters.ContainsKey('Filter')) { $query.Filter = $Filter }
  try { $rows = @(Get-CimInstance @query) }
  catch {
    $query.Remove('ClassName')
    $query.Class = $ClassName
    $query.ErrorAction = $ErrorActionPreference
    try { $rows = @(Get-WmiObject @query) }
    catch {
      # Terminating exceptions can escape even when a provider is called silently.
      if ($ErrorActionPreference -eq 'SilentlyContinue' -or $ErrorActionPreference -eq 'Ignore') { return }
      throw
    }
  }
  $rows
}
`

// CIM returns DateTime; classic WMI returns a DMTF timestamp.
export const WIN32_DATE_CONVERSION = String.raw`
function Convert-Mt3kWin32Date($Value) {
  if ($null -eq $Value) { return $null }
  if ($Value -is [DateTime]) { return $Value }
  if ($Value -is [string] -and $Value -match '^\d{14}\.\d{6}[+-]\d{3}$') {
    return [System.Management.ManagementDateTimeConverter]::ToDateTime($Value)
  }
  return [DateTime]$Value
}
`
