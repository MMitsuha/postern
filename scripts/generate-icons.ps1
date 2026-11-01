Add-Type -AssemblyName System.Drawing
$assetRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\build'))
[IO.Directory]::CreateDirectory($assetRoot) | Out-Null
$bitmap = New-Object Drawing.Bitmap 1024,1024
$graphics = [Drawing.Graphics]::FromImage($bitmap)
$graphics.SmoothingMode = [Drawing.Drawing2D.SmoothingMode]::AntiAlias
$graphics.TextRenderingHint = [Drawing.Text.TextRenderingHint]::AntiAliasGridFit
$graphics.Clear([Drawing.ColorTranslator]::FromHtml('#f3f2f2'))
$brass = [Drawing.ColorTranslator]::FromHtml('#b68235')
$pen = New-Object Drawing.Pen $brass,8
$graphics.DrawRectangle($pen,174,132,676,760)
$softPen = New-Object Drawing.Pen ([Drawing.Color]::FromArgb(80,$brass)),3
$graphics.DrawRectangle($softPen,208,166,608,692)
$font = New-Object Drawing.Font 'Georgia',530,([Drawing.FontStyle]::Italic),([Drawing.GraphicsUnit]::Pixel)
$brush = New-Object Drawing.SolidBrush $brass
$graphics.DrawString('P',$font,$brush,235,180)
$graphics.DrawLine($pen,350,764,640,764)
$bitmap.Save((Join-Path $assetRoot 'icon.png'),[Drawing.Imaging.ImageFormat]::Png)
$small = New-Object Drawing.Bitmap 256,256
$smallGraphics = [Drawing.Graphics]::FromImage($small)
$smallGraphics.InterpolationMode = [Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
$smallGraphics.DrawImage($bitmap,0,0,256,256)
$stream = New-Object IO.MemoryStream
$small.Save($stream,[Drawing.Imaging.ImageFormat]::Png)
$pngBytes = $stream.ToArray()
$icoStream = [IO.File]::Create((Join-Path $assetRoot 'icon.ico'))
$writer = New-Object IO.BinaryWriter $icoStream
$writer.Write([uint16]0); $writer.Write([uint16]1); $writer.Write([uint16]1)
$writer.Write([byte]0); $writer.Write([byte]0); $writer.Write([byte]0); $writer.Write([byte]0)
$writer.Write([uint16]1); $writer.Write([uint16]32); $writer.Write([uint32]$pngBytes.Length); $writer.Write([uint32]22); $writer.Write($pngBytes)
$writer.Dispose()
$fullPng = [IO.File]::ReadAllBytes((Join-Path $assetRoot 'icon.png'))
$icnsStream = [IO.File]::Create((Join-Path $assetRoot 'icon.icns'))
$icnsWriter = New-Object IO.BinaryWriter $icnsStream
$icnsWriter.Write([Text.Encoding]::ASCII.GetBytes('icns'))
$totalBytes = [BitConverter]::GetBytes([uint32]($fullPng.Length + 16)); [Array]::Reverse($totalBytes); $icnsWriter.Write($totalBytes)
$icnsWriter.Write([Text.Encoding]::ASCII.GetBytes('ic10'))
$chunkBytes = [BitConverter]::GetBytes([uint32]($fullPng.Length + 8)); [Array]::Reverse($chunkBytes); $icnsWriter.Write($chunkBytes)
$icnsWriter.Write($fullPng); $icnsWriter.Dispose()
$font.Dispose(); $brush.Dispose(); $pen.Dispose(); $softPen.Dispose(); $graphics.Dispose(); $bitmap.Dispose(); $smallGraphics.Dispose(); $small.Dispose(); $stream.Dispose()
Write-Output 'Created build/icon.png, icon.ico, and icon.icns'
