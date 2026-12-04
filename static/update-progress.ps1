# Mini Code 업데이트 진행 창
# Mini Code 가 닫힌 뒤에도 보이도록 따로 뜨는 작은 창이다 (main/updater.ts 가 임시 폴더에 복사해 실행).
#  1) 이전 Mini Code 가 완전히 닫히길 기다리고
#  2) 새 버전을 설치(Setup /S) 하거나 새 Portable 을 켜고
#  3) 새 Mini Code 창이 실제로 뜨면 스스로 닫힌다.
# 지난번에 걸린 시간을 기억해 두었다가 진행 막대를 그만큼 채운다.
param(
  [string]$Mode = 'setup',        # setup | portable
  [string]$Target = '',           # 실행할 Setup 또는 Portable exe
  [string]$From = '',
  [string]$To = '',
  [int]$WaitPid = 0,              # 닫히길 기다릴 이전 Mini Code
  [string]$TimeFile = '',         # 걸린 시간 기록 (다음 예상 시간)
  [int]$Test = 0,                 # 1: 테스트 (아무것도 실행하지 않고 흉내만)
  [string]$Shot = ''              # 테스트: 창 모습을 그림 파일로 (예: a.png;b.png 를 1초, 4초에)
)

$ErrorActionPreference = 'SilentlyContinue'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()

$bg = [System.Drawing.Color]::FromArgb(26, 28, 32)
$panel = [System.Drawing.Color]::FromArgb(38, 41, 46)
$fg = [System.Drawing.Color]::FromArgb(222, 224, 228)
$muted = [System.Drawing.Color]::FromArgb(140, 146, 156)
$accent = [System.Drawing.Color]::FromArgb(91, 141, 239)
$ok = [System.Drawing.Color]::FromArgb(76, 175, 125)
$bad = [System.Drawing.Color]::FromArgb(229, 83, 75)
$font = 'Malgun Gothic'

$form = New-Object System.Windows.Forms.Form
$form.Text = 'Mini Code 업데이트'
$form.FormBorderStyle = 'None'
$form.StartPosition = 'CenterScreen'
$form.ClientSize = New-Object System.Drawing.Size(440, 168)
$form.BackColor = $bg
$form.TopMost = $true
$form.ShowInTaskbar = $true

# 테두리 + 위쪽 강조선
$form.Add_Paint({
  param($s, $e)
  $pen = New-Object System.Drawing.Pen($panel, 1)
  $e.Graphics.DrawRectangle($pen, 0, 0, $form.ClientSize.Width - 1, $form.ClientSize.Height - 1)
  $brush = New-Object System.Drawing.SolidBrush($script:topColor)
  $e.Graphics.FillRectangle($brush, 0, 0, $form.ClientSize.Width, 2)
})
$script:topColor = $accent

# 창 끌어서 옮기기
$script:drag = $null
$form.Add_MouseDown({ param($s, $e) $script:drag = $e.Location })
$form.Add_MouseUp({ $script:drag = $null })
$form.Add_MouseMove({
  param($s, $e)
  if ($script:drag) { $form.Location = New-Object System.Drawing.Point(($form.Left + $e.X - $script:drag.X), ($form.Top + $e.Y - $script:drag.Y)) }
})

function New-Label($text, $x, $y, $w, $h, $size, $color, $bold = $false) {
  $l = New-Object System.Windows.Forms.Label
  $l.Text = $text
  $l.Location = New-Object System.Drawing.Point($x, $y)
  $l.Size = New-Object System.Drawing.Size($w, $h)
  $style = if ($bold) { [System.Drawing.FontStyle]::Bold } else { [System.Drawing.FontStyle]::Regular }
  $l.Font = New-Object System.Drawing.Font($font, $size, $style)
  $l.ForeColor = $color
  $l.BackColor = [System.Drawing.Color]::Transparent
  $form.Controls.Add($l)
  return $l
}

$title = New-Label 'Mini Code 업데이트 중' 22 18 300 26 12 $fg $true
$ver = New-Label "$From → $To" 300 22 118 20 9 $muted
$ver.TextAlign = 'TopRight'
$step = New-Label 'Mini Code 를 닫는 중…' 22 54 396 22 10 $fg
$track = New-Object System.Windows.Forms.Panel
$track.Location = New-Object System.Drawing.Point(22, 86)
$track.Size = New-Object System.Drawing.Size(396, 4)
$track.BackColor = $panel
$form.Controls.Add($track)
$bar = New-Object System.Windows.Forms.Panel
$bar.Location = New-Object System.Drawing.Point(0, 0)
$bar.Size = New-Object System.Drawing.Size(0, 4)
$bar.BackColor = $accent
$track.Controls.Add($bar)
$time = New-Label '' 22 100 396 20 9 $muted
$note = New-Label '잠시만 기다려 주세요. 끝나면 Mini Code 가 저절로 다시 열려요.' 22 128 396 34 8.5 $muted
foreach ($c in @($title, $ver, $step, $time, $note)) {
  $c.Add_MouseDown({ param($s, $e) $script:drag = $e.Location })
  $c.Add_MouseUp({ $script:drag = $null })
  $c.Add_MouseMove({ param($s, $e) if ($script:drag) { $form.Location = New-Object System.Drawing.Point(($form.Left + $e.X - $script:drag.X), ($form.Top + $e.Y - $script:drag.Y)) } })
}

$closeBtn = New-Object System.Windows.Forms.Button
$closeBtn.Text = '닫기'
$closeBtn.Size = New-Object System.Drawing.Size(70, 26)
$closeBtn.Location = New-Object System.Drawing.Point(348, 130)
$closeBtn.FlatStyle = 'Flat'
$closeBtn.FlatAppearance.BorderColor = $panel
$closeBtn.BackColor = $panel
$closeBtn.ForeColor = $fg
$closeBtn.Font = New-Object System.Drawing.Font($font, 9)
$closeBtn.Visible = $false
$closeBtn.Add_Click({ $form.Close() })
$form.Controls.Add($closeBtn)

# 지난번 걸린 시간 (초)
$expected = 0
if ($TimeFile -and (Test-Path $TimeFile)) { [int]::TryParse((Get-Content $TimeFile -Raw).Trim(), [ref]$expected) | Out-Null }

$t0 = Get-Date
$script:phase = 'wait-old'      # wait-old → install → wait-new → done / fail
$script:proc = $null
$script:phaseStart = $t0
$script:marquee = 0
$script:testDone = $null

function Set-Phase($p, $text) {
  $script:phase = $p
  $script:phaseStart = Get-Date
  $step.Text = $text
}

function Finish-Fail($text) {
  $script:phase = 'fail'
  $script:topColor = $bad
  $form.Invalidate()
  $bar.BackColor = $bad
  $bar.Left = 0
  $bar.Width = $track.Width
  $title.Text = '업데이트하지 못했습니다'
  $step.Text = $text
  $step.Size = New-Object System.Drawing.Size(396, 40)
  $track.Top = 100
  $time.Visible = $false
  $note.Visible = $false
  $closeBtn.Visible = $true
  $form.Activate()
}

function Find-NewWindow {
  if ($Test) { return ((Get-Date) - $script:phaseStart).TotalSeconds -gt 2 }
  $p = Get-Process -Name 'Mini Code' | Where-Object { $_.MainWindowHandle -ne 0 -and $_.StartTime -gt $t0 }
  return [bool]$p
}

$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 50
$timer.Add_Tick({
  $elapsed = ((Get-Date) - $t0).TotalSeconds
  if ($script:phase -ne 'done' -and $script:phase -ne 'fail') {
    $secs = [int][math]::Floor($elapsed)
    $time.Text = if ($expected -gt 0) { "${secs}초 지남 · 보통 약 ${expected}초 걸려요" } else { "${secs}초 지남" }
    if ($expected -gt 0) {
      # 예상 시간만큼 채우되 끝나기 전에는 95% 에서 기다린다
      $frac = [math]::Min(0.95, $elapsed / [math]::Max(1, $expected))
      $bar.Left = 0
      $bar.Width = [int]($track.Width * $frac)
    } else {
      # 처음이라 예상 시간을 모르면 왔다 갔다 하는 막대
      $script:marquee = ($script:marquee + 6) % ($track.Width + 120)
      $bar.Width = 120
      $bar.Left = $script:marquee - 120
    }
  }

  if ($Shot) {
    $shots = $Shot.Split(';')
    $at = @(2.5, 5.5)
    for ($i = 0; $i -lt $shots.Count; $i++) {
      if (-not $script:shotDone) { $script:shotDone = @{} }
      if ($elapsed -gt $at[$i] -and -not $script:shotDone[$i]) {
        $script:shotDone[$i] = $true
        $bmp = New-Object System.Drawing.Bitmap($form.Width, $form.Height)
        $form.DrawToBitmap($bmp, (New-Object System.Drawing.Rectangle(0, 0, $form.Width, $form.Height)))
        $bmp.Save($shots[$i])
      }
    }
  }

  switch ($script:phase) {
    'wait-old' {
      $alive = $false
      if ($WaitPid -gt 0 -and -not $Test) { $alive = [bool](Get-Process -Id $WaitPid) }
      if ($Test) { $alive = ((Get-Date) - $script:phaseStart).TotalSeconds -lt 1.5 }
      if (-not $alive -or ((Get-Date) - $script:phaseStart).TotalSeconds -gt 30) {
        if ($Mode -eq 'portable') {
          Set-Phase 'wait-new' '새 버전을 여는 중… (처음 열 때는 압축을 푸느라 조금 걸려요)'
          if (-not $Test) { $script:proc = Start-Process -FilePath $Target -ArgumentList '--after-update' -PassThru }
        } else {
          Set-Phase 'install' '새 버전을 설치하는 중…'
          if ($Test) { $script:testDone = (Get-Date).AddSeconds(3) }
          else { $script:proc = Start-Process -FilePath $Target -ArgumentList '/S', '--force-run' -PassThru }
        }
        if (-not $Test -and -not $script:proc) { Finish-Fail '새 버전을 실행하지 못했습니다. 빌드 폴더의 Setup 을 직접 실행해 주세요.' }
      }
    }
    'install' {
      $exited = if ($Test) { (Get-Date) -gt $script:testDone } else { $script:proc.HasExited }
      if ($exited) {
        $code = if ($Test) { 0 } else { $script:proc.ExitCode }
        if ($code -ne 0 -and $code -ne $null) { Finish-Fail "설치 프로그램이 오류로 끝났습니다 (코드 $code). 빌드 폴더의 Setup 을 직접 실행해 주세요." }
        else { Set-Phase 'wait-new' '설치 완료 · 새 버전을 여는 중…' }
      } elseif (((Get-Date) - $script:phaseStart).TotalSeconds -gt 300) {
        Finish-Fail '설치가 너무 오래 걸립니다. 잠시 뒤 Mini Code 를 직접 열어 보세요.'
      }
    }
    'wait-new' {
      if (Find-NewWindow) {
        $script:phase = 'done'
        $total = [int][math]::Ceiling(((Get-Date) - $t0).TotalSeconds)
        if ($TimeFile -and -not $Test) { Set-Content -Path $TimeFile -Value $total -Encoding ASCII }
        $script:topColor = $ok
        $form.Invalidate()
        $bar.BackColor = $ok
        $bar.Left = 0
        $bar.Width = $track.Width
        $title.Text = "업데이트 완료 · $To"
        $step.Text = 'Mini Code 가 다시 열렸어요.'
        $time.Text = "${total}초 걸렸어요"
        $script:closeAt = (Get-Date).AddSeconds(1.2)
      } elseif (((Get-Date) - $script:phaseStart).TotalSeconds -gt 120) {
        Finish-Fail '새 버전 창이 뜨지 않습니다. 시작 메뉴나 바탕 화면에서 Mini Code 를 직접 열어 보세요.'
      }
    }
    'done' {
      if ((Get-Date) -gt $script:closeAt) { $timer.Stop(); $form.Close() }
    }
  }
})

# 숨김(-WindowStyle Hidden)으로 실행되면 Windows 가 "처음 여는 창" 에도 숨김을 적용한다.
# 보이지 않는 빈 창을 먼저 한 번 열고 닫아서 그 숨김 설정을 써 버린다.
$dummy = New-Object System.Windows.Forms.Form
$dummy.ShowInTaskbar = $false
$dummy.Opacity = 0
$dummy.FormBorderStyle = 'None'
$dummy.Size = New-Object System.Drawing.Size(1, 1)
$dummy.Show()
$dummy.Hide()
$dummy.Dispose()

$form.Add_Shown({ $form.Activate(); $timer.Start() })
[System.Windows.Forms.Application]::Run($form)
