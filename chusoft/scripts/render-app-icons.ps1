# Чусофт встреча: PNG-иконки приложений из логотипа (буква «Ч» из images/watermark.svg).
# Запуск из корня репозитория: powershell -File chusoft/scripts/render-app-icons.ps1
# Иконки временные, как и логотип: при смене логотипа поменять путь $LetterPath и цвета и перезапустить.

Add-Type -AssemblyName System.Drawing

$Brand = [System.Drawing.ColorTranslator]::FromHtml('#1E5BD8')
$BrandDebug = [System.Drawing.ColorTranslator]::FromHtml('#E8590C')
# Путь «Ч» в системе координат 32x32 (команды M h v c V z, как в SVG)
$LetterPath = 'M9.6 7.5h3.7v7.5c0 1.8 1.2 2.7 2.9 2.7 1.3 0 2.5-.4 3.5-1V7.5h3.7v17h-3.7v-4.6c-1.3.7-2.7 1.1-4.4 1.1-3.6 0-5.7-2-5.7-5.4V7.5z'

function New-LetterPath([double]$scale, [double]$dx, [double]$dy) {
    $tokens = [regex]::Matches($LetterPath, '[MhvcVz]|-?(\d+\.?\d*|\.\d+)') | ForEach-Object { $_.Value }
    $path = New-Object System.Drawing.Drawing2D.GraphicsPath
    $x = 0.0; $y = 0.0; $i = 0; $cmd = ''
    $pt = { param($px, $py) New-Object System.Drawing.PointF ([single]($px * $scale + $dx)), ([single]($py * $scale + $dy)) }
    while ($i -lt $tokens.Count) {
        if ($tokens[$i] -match '^[MhvcVz]$') { $cmd = $tokens[$i]; $i++ }
        switch -CaseSensitive ($cmd) {
            'M' { $x = [double]$tokens[$i]; $y = [double]$tokens[$i + 1]; $i += 2; $path.StartFigure() }
            'h' { $nx = $x + [double]$tokens[$i]; $path.AddLine((& $pt $x $y), (& $pt $nx $y)); $x = $nx; $i++ }
            'v' { $ny = $y + [double]$tokens[$i]; $path.AddLine((& $pt $x $y), (& $pt $x $ny)); $y = $ny; $i++ }
            'V' { $ny = [double]$tokens[$i]; $path.AddLine((& $pt $x $y), (& $pt $x $ny)); $y = $ny; $i++ }
            'c' {
                $c1x = $x + [double]$tokens[$i]; $c1y = $y + [double]$tokens[$i + 1]
                $c2x = $x + [double]$tokens[$i + 2]; $c2y = $y + [double]$tokens[$i + 3]
                $ex = $x + [double]$tokens[$i + 4]; $ey = $y + [double]$tokens[$i + 5]
                $path.AddBezier((& $pt $x $y), (& $pt $c1x $c1y), (& $pt $c2x $c2y), (& $pt $ex $ey))
                $x = $ex; $y = $ey; $i += 6
            }
            'z' { $path.CloseFigure() }
        }
    }
    return $path
}

# kind: square — непрозрачный квадрат (iOS сам скругляет), rounded — скруглённый квадрат на прозрачном фоне,
# glyph — белая буква на прозрачном фоне (CallKit)
# canvas — размер картинки, если логотип меньше холста (заставка iOS: логотип в центре прозрачного холста)
function Save-Icon([string]$file, [int]$size, [string]$kind, [System.Drawing.Color]$color, [int]$canvas = 0) {
    if ($canvas -eq 0) { $canvas = $size }
    # Иконки iOS должны быть без прозрачности (App Store не принимает 1024 px с альфа-каналом)
    $format = if ($kind -eq 'square') { 'Format24bppRgb' } else { 'Format32bppArgb' }
    $bmp = New-Object System.Drawing.Bitmap $canvas, $canvas, ([System.Drawing.Imaging.PixelFormat]::$format)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.SmoothingMode = 'AntiAlias'
    $g.Clear([System.Drawing.Color]::Transparent)
    $g.TranslateTransform(($canvas - $size) / 2, ($canvas - $size) / 2)
    $s = $size / 32.0
    if ($kind -eq 'square') {
        $g.Clear($color)
    } elseif ($kind -eq 'rounded') {
        $r = 8 * $s; $d = 2 * $r
        $bg = New-Object System.Drawing.Drawing2D.GraphicsPath
        $bg.AddArc(0, 0, $d, $d, 180, 90); $bg.AddArc($size - $d, 0, $d, $d, 270, 90)
        $bg.AddArc($size - $d, $size - $d, $d, $d, 0, 90); $bg.AddArc(0, $size - $d, $d, $d, 90, 90)
        $bg.CloseFigure()
        $g.FillPath((New-Object System.Drawing.SolidBrush $color), $bg)
    }
    # Буква занимает ~55% высоты, по центру
    $scale = $s * 0.95
    $dx = $size / 2 - 16.45 * $scale
    $dy = $size / 2 - 16.0 * $scale
    $g.FillPath([System.Drawing.Brushes]::White, (New-LetterPath $scale $dx $dy))
    $g.Dispose()
    New-Item -ItemType Directory -Force (Split-Path $file) | Out-Null
    $bmp.Save($file, [System.Drawing.Imaging.ImageFormat]::Png)
    $bmp.Dispose()
}

$root = (Resolve-Path "$PSScriptRoot/../..").Path
$assets = "$root/ios/app/src/Images.xcassets"
$ios = @{
    'AppIcon-29@2x.png' = 58; 'AppIcon-29@3x.png' = 87; 'AppIcon-40@2x.png' = 80; 'AppIcon-60@2x.png' = 120
    'AppIcon-60@3x.png' = 180; 'AppIcon-76@1x.png' = 76; 'AppIcon-76@2x.png' = 152; 'AppIcon-83.5@2x.png' = 167
    'AppIcon-1024@1x.png' = 1024
}
foreach ($name in $ios.Keys) {
    Save-Icon "$assets/AppIconRelease.appiconset/$name" $ios[$name] 'square' $Brand
    Save-Icon "$assets/AppIconDebug.appiconset/$name" $ios[$name] 'square' $BrandDebug
}
foreach ($k in @{ '1x' = 1; '2x' = 2; '3x' = 3 }.GetEnumerator()) {
    Save-Icon "$assets/LaunchScreen.imageset/LaunchScreen-480@$($k.Key).png" (160 * $k.Value) 'rounded' $Brand (480 * $k.Value)
}
foreach ($k in @{ '1x' = 40; '2x' = 80; '3x' = 120 }.GetEnumerator()) {
    Save-Icon "$assets/CallKitIcon.imageset/CallKit@$($k.Key).png" $k.Value 'glyph' $Brand
}
# Иконка для карточки в RuStore (512x512)
Save-Icon "$root/chusoft/branding/store/icon-512.png" 512 'square' $Brand
Write-Output 'icons rendered'
