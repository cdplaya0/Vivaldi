package com.vivaldi.beocontrol

import androidx.compose.material3.ColorScheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color

private val Paper = Color(0xFFF7F6F2)
private val PaperDeep = Color(0xFFEFEEE9)
private val Ink = Color(0xFF171715)
private val InkSoft = Color(0xFF555550)
private val FutureBlue = Color(0xFF15389B)
private val Line = Color(0xFFD7D6D0)
private val HeritageRed = Color(0xFFBC2915)

private val BeocontrolColors: ColorScheme = lightColorScheme(
    primary = FutureBlue,
    onPrimary = Paper,
    primaryContainer = PaperDeep,
    onPrimaryContainer = Ink,
    secondary = InkSoft,
    onSecondary = Paper,
    background = Paper,
    onBackground = Ink,
    surface = Paper,
    onSurface = Ink,
    surfaceVariant = PaperDeep,
    onSurfaceVariant = InkSoft,
    outline = Line,
    error = HeritageRed,
    onError = Paper,
)

@Composable
fun BeocontrolTheme(content: @Composable () -> Unit) {
    MaterialTheme(
        colorScheme = BeocontrolColors,
        content = content,
    )
}
