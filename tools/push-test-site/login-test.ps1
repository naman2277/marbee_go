# Plays the part of a shop's server after a customer logs in: tells Marbee who a browser belongs to (D-069).
# The API key is typed hidden and is not saved or shown.
$browser = (Read-Host 'Browser ID (from the test shop page)').Trim()
$email = (Read-Host 'Email of an existing Marbee customer').Trim()
$secure = Read-Host 'Secret API key (hidden)' -AsSecureString
$key = [Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)).Trim()
$body = @{ anonymous_id = $browser; email = $email } | ConvertTo-Json
try {
  Invoke-RestMethod -Method Post -Uri 'https://uqffhyaftlwetqigfenp.supabase.co/functions/v1/identify' -Headers @{ 'x-api-key' = $key } -ContentType 'application/json' -Body $body | ConvertTo-Json
} catch {
  if ($_.ErrorDetails) { $_.ErrorDetails.Message } else { $_.Exception.Message }
}
