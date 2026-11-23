// This read-only script ships with the export. Keep input in expected-package.json,
// never interpolate authored instructions into executable PowerShell.
export const MODERN_PACKAGE_PREFLIGHT = String.raw`param(
  [Parameter(Mandatory = $true)][string]$SolutionPath
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
Add-Type -AssemblyName System.IO.Compression.FileSystem

$expected = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'expected-package.json') -Encoding UTF8 -Raw | ConvertFrom-Json
if ($expected.schemaName -notmatch '^[A-Za-z][A-Za-z0-9_]{1,99}$') {
  throw 'Invalid expected agent identity.'
}
if ((Get-Item -LiteralPath $SolutionPath).Length -gt 64MB) {
  throw 'Solution exceeds the preflight size limit.'
}
$zip = [System.IO.Compression.ZipFile]::OpenRead((Resolve-Path -LiteralPath $SolutionPath).Path)
try {
  if ($zip.Entries.Count -gt 20000) { throw 'Too many solution entries.' }
  function Read-Entry([string]$name) {
    $entries = @($zip.Entries | Where-Object { $_.FullName -ceq $name })
    if ($entries.Count -ne 1 -or $entries[0].Length -gt 2MB) {
      throw 'A required solution entry is missing, duplicated, or too large.'
    }
    $reader = [System.IO.StreamReader]::new($entries[0].Open())
    try { return $reader.ReadToEnd() } finally { $reader.Dispose() }
  }
  function Read-XmlEntry([string]$name) {
    $settings = [System.Xml.XmlReaderSettings]::new()
    $settings.DtdProcessing = [System.Xml.DtdProcessing]::Prohibit
    $settings.XmlResolver = $null
    $text = [System.IO.StringReader]::new((Read-Entry $name))
    $reader = [System.Xml.XmlReader]::Create($text, $settings)
    try {
      $document = [System.Xml.XmlDocument]::new()
      $document.XmlResolver = $null
      $document.Load($reader)
      return ,$document
    } finally { $reader.Dispose(); $text.Dispose() }
  }
  function Require-XmlValue($xml, [string]$xpath, [string]$value, [string]$label) {
    $node = $xml.SelectSingleNode($xpath)
    $actual = if ($null -eq $node) { $null } elseif ($node.NodeType -eq [System.Xml.XmlNodeType]::Attribute) { $node.Value } else { $node.InnerText }
    if ($actual -cne $value) {
      throw "Package preflight failed: $label was not preserved. Do not import."
    }
  }
  function Normalize-Data([string]$value) {
    return $value.Replace(([string][char]13 + [char]10), [string][char]10).TrimEnd([char]10)
  }
  $bot = Read-XmlEntry ("bots/" + $expected.schemaName + "/bot.xml")
  Require-XmlValue $bot '/bot/@schemaname' $expected.schemaName 'agent schema'
  Require-XmlValue $bot '/bot/name' $expected.displayName 'agent name'
  Require-XmlValue $bot '/bot/language' ([string]$expected.language) 'language'
  Require-XmlValue $bot '/bot/authenticationmode' '2' 'Microsoft authentication'
  Require-XmlValue $bot '/bot/authenticationtrigger' '1' 'required sign-in'
  Require-XmlValue $bot '/bot/accesscontrolpolicy' '1' 'reader access policy'
  Require-XmlValue $bot '/bot/template' 'cliagent-1.0.0' 'modern template'
  $config = Read-Entry ("bots/" + $expected.schemaName + "/configuration.json") | ConvertFrom-Json
  if ($config.authoringModel -cne 'CliCopilot' -or
      $config.recognizer.'$kind' -cne 'CLICopilotRecognizer' -or
      $config.agentSettings.model.series -cne $expected.model) {
    throw 'Package preflight failed: modern harness or model was not preserved. Do not import.'
  }
  $segments = @($config.agentSettings.instructions.segments)
  if ($segments.Count -ne 1 -or $segments[0].'$kind' -cne 'StaticSegment' -or
      $null -eq $segments[0].PSObject.Properties['value'] -or
      $segments[0].value -cne $expected.instructions) {
    throw 'Package preflight failed: instruction text was not preserved. Do not import.'
  }
  foreach ($component in $expected.components) {
    if ($component.schemaName.Length -gt 100) { throw 'Component identity exceeds the supported limit.' }
    $xml = Read-XmlEntry ("botcomponents/" + $component.schemaName + "/botcomponent.xml")
    Require-XmlValue $xml '/botcomponent/@schemaname' $component.schemaName 'component identity'
    Require-XmlValue $xml '/botcomponent/parentbotid/schemaname' $expected.schemaName 'component parent'
    Require-XmlValue $xml '/botcomponent/componenttype' ([string]$component.componentType) 'component type'
    Require-XmlValue $xml '/botcomponent/name' $component.name 'component name'
    $data = Read-Entry ("botcomponents/" + $component.schemaName + "/data")
    if ([string]::IsNullOrWhiteSpace($component.data) -or
        (Normalize-Data $data) -cne (Normalize-Data $component.data)) {
      throw 'Package preflight failed: component content does not match the reviewed YAML. Do not import.'
    }
  }
  Write-Output 'Package identity, instructions, model, language, authentication, component links and contents match the request.'
  Write-Output 'This is not an import, runtime evaluation, permission check, or publication.'
} finally { $zip.Dispose() }
`
