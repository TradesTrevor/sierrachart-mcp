export const PITFALLS_GUIDE = `# Sierra Chart ACSIL Pitfalls & Modern Idioms (2980+)

Always verify exact signatures against your local headers via \`lookup_acsil\` before writing code.

## 1. Windows min/max Macro Collision
\`scstructures.h\` includes \`<windows.h>\` and defines \`min(a,b)\` / \`max(a,b)\` macros when \`NOMINMAX\` is unset.
- **Wrong:** \`std::max(a, b)\` -> MSVC syntax error.
- **Right:** \`(std::max)(a, b)\` and \`(std::min)(a, b)\`. Never add \`#define NOMINMAX\` globally if older studies rely on bare \`max\`.

## 2. Sierra 2980+ Double Precision Chart Arrays
In Sierra Chart 2980+, \`t_ChartArrayDataType\` changed from \`float\` to \`double\`.
- Store prices and intermediate accumulators in \`double\` or \`t_ChartArrayDataType\`.
- Convert prices to integer ticks using \`sc.PriceValueToTicks(p)\` (\`int64_t\`) rather than floating-point equality.

## 3. Removed \`HMS_TIME\` Macro
\`HMS_TIME(h, m, s)\` was removed in 2980+.
- **Right:** \`SCDateTime::HMSToTime(h, m, s)\` (returns \`int\` seconds since midnight).

## 4. V2 Trade Statistics (\`GetTradeStatisticsForSymbolV2\`)
- Always set \`sc.MaintainTradeStatisticsAndTradesData = 1;\` in \`sc.SetDefaults\` (defaults to \`0\`, returning all zeros silently!).
- Use \`n_ACSIL::s_TradeStatistics\` fields: \`TotalFlatToFlatTrades\`, \`TotalTrades\`, \`WinningTrades\`, \`LosingTrades\`, \`LastTradeProfitLoss\`, \`LastExitDateTime\`.
- Do NOT access legacy \`s_ACSTradeStatistics\` fields (\`TotalWinningTrades\` / \`TotalLosingTrades\`).
- For whole-account daily P&L (prop firm daily loss rules across ES+NQ), use \`sc.GetTradeAccountData(Fields, sc.SelectedTradeAccount)\` and read \`m_DailyProfitLoss + m_OpenPositionsProfitLoss\`.

## 5. \`GetBarHasClosedStatus(sc.ArraySize - 1)\`
In \`sierrachart.h\`, \`GetBarHasClosedStatus(i)\` simply checks \`i != ArraySize - 1\`. Checking \`== BHCS_BAR_HAS_CLOSED\` on the last bar is always false.
- Compare bar end time against \`sc.GetCurrentDateTime()\` (which respects Chart Replay!).

## 6. Chart Replay Safety
- Use \`sc.GetCurrentDateTime()\` (or \`sc.IsReplayRunning()\` + \`sc.CurrentDateTimeForReplay\`) instead of raw \`sc.CurrentSystemDateTime\`.
- When reading a faster secondary chart (e.g., 1m ATR from a 5m HUD chart), clamp source bars to \`TapeNow\` so single-chart replay never leaks future bars.

## 7. GDI Drawing & DPI Safety
- Register \`sc.p_GDIFunction = DrawFn;\` and ALWAYS clear \`sc.p_GDIFunction = nullptr;\` when \`sc.LastCallToFunction || sc.HideStudy\`.
- Avoid calling \`SetTextFont\` repeatedly inside loops; select one font per pass and measure on the live HDC with \`GetTextSize\` / \`GetTextHeight\` to avoid DPI overlap.
- Use **pure ASCII** in \`s_UseTool::Text\` and \`DrawTextAt\` strings (Windows GDI \`DrawTextA\` corrupts UTF-8 arrows/symbols).

## 8. Market Profile / TPO Charts
- \`sc.GetVolumeAtPriceDataForStudyProfile\` returns \`s_VolumeAtPriceV2\` (Volume/Bid/Ask/Trades) and has **NO** per-price TPO letter count.
- Use \`sc.GetStudyProfileInformation\` for profile bounds (\`m_BeginIndex\`, \`m_EndIndex\`, \`m_HighestPrice\`, \`m_LowestPrice\`, \`m_TPOPOCPrice\`, \`m_TPOValueAreaHigh/Low\`), set \`sc.CalculationPrecedence = LOW_PREC_LEVEL\` (or \`VERY_LOW_PREC_LEVEL\`), and rebuild TPO distributions from chart bars.

## 9. Memory & Input Stability
- Sierra compiles DLLs with \`/GR-\` (RTTI disabled): never use \`dynamic_cast\` or \`typeid\`.
- Free every \`SetPersistentPointer\` allocation in \`if (sc.LastCallToFunction)\` and reset to \`nullptr\`.
- Never renumber existing \`sc.Input[N]\` indexes; append new inputs at the end so saved chartbooks stay compatible.
`

export const TEMPLATES_GUIDE = `# Sierra Chart ACSIL Starter Templates (2980+ Safe)

## 1. Minimal Subgraph Study (Double-Safe)
\`\`\`cpp
#include "sierrachart.h"

SCSFExport scsf_ExampleMovingAverage(SCStudyInterfaceRef sc)
{
    SCSubgraphRef Subgraph_Avg = sc.Subgraph[0];
    SCInputRef Input_Length = sc.Input[0];

    if (sc.SetDefaults)
    {
        sc.GraphName = "Example Moving Average";
        sc.GraphRegion = 0;
        sc.AutoLoop = 1;

        Subgraph_Avg.Name = "Avg";
        Subgraph_Avg.DrawStyle = DRAWSTYLE_LINE;
        Subgraph_Avg.PrimaryColor = RGB(80, 180, 255);
        Subgraph_Avg.LineWidth = 2;

        Input_Length.Name = "Length";
        Input_Length.SetInt(20);
        Input_Length.SetIntLimits(1, 500);
        return;
    }

    const int len = (std::max)(1, Input_Length.GetInt());
    sc.SimpleMovAvg(sc.BaseDataIn[SC_LAST], Subgraph_Avg, len);
}
\`\`\`

## 2. GDI HUD Panel (Teardown-Safe, Single-Font DPI Safe)
\`\`\`cpp
#include "sierrachart.h"

struct HudState
{
    SCString Line1;
    SCString Line2;
};

static void DrawHudGDI(HWND WindowHandle, HDC DeviceContext, SCStudyInterfaceRef sc)
{
    const auto* st = static_cast<const HudState*>(sc.GetPersistentPointer(1));
    if (!st) return;

    n_ACSIL::s_GraphicsFont font;
    font.m_FaceName = "Consolas";
    font.m_Height = 14;
    font.m_Weight = FW_SEMIBOLD;
    sc.Graphics.SetTextFont(font);

    n_ACSIL::s_GraphicsBrush bgBrush;
    bgBrush.m_BrushColor.SetRGB(15, 23, 36);
    n_ACSIL::s_GraphicsPen borderPen;
    borderPen.m_PenColor.SetRGB(56, 82, 118);
    borderPen.m_Width = 1;

    const int left = sc.StudyRegionLeftCoordinate + 12;
    const int top = sc.StudyRegionTopCoordinate + 12;
    const int right = left + 220;
    const int bottom = top + 52;

    sc.Graphics.SetBrush(bgBrush);
    sc.Graphics.SetPen(borderPen);
    sc.Graphics.DrawRectangle(left, top, right, bottom);

    n_ACSIL::s_GraphicsColor textColor;
    textColor.SetRGB(230, 238, 248);
    sc.Graphics.SetTextColor(textColor);
    sc.Graphics.SetBackgroundColor(bgBrush.m_BrushColor);
    sc.Graphics.DrawTextAt(st->Line1, left + 10, top + 8);
    sc.Graphics.DrawTextAt(st->Line2, left + 10, top + 28);

    sc.Graphics.ResetTextFont();
    sc.Graphics.ResetTextColor();
    sc.Graphics.ResetBackgroundColor();
    sc.Graphics.ResetBrush();
    sc.Graphics.ResetPen();
}

SCSFExport scsf_ExampleGdiHud(SCStudyInterfaceRef sc)
{
    if (sc.SetDefaults)
    {
        sc.GraphName = "Example GDI HUD";
        sc.GraphRegion = 0;
        sc.AutoLoop = 0;
        sc.DisplayStudyInputValues = 0;
        return;
    }

    auto* st = static_cast<HudState*>(sc.GetPersistentPointer(1));
    if (sc.LastCallToFunction)
    {
        sc.p_GDIFunction = nullptr;
        delete st;
        sc.SetPersistentPointer(1, nullptr);
        return;
    }
    if (sc.HideStudy)
    {
        sc.p_GDIFunction = nullptr;
        return;
    }
    if (!st)
    {
        st = new HudState();
        sc.SetPersistentPointer(1, st);
    }

    st->Line1.Format("SYM: %s", sc.Symbol.GetChars());
    st->Line2.Format("LAST: %.2f", sc.ArraySize > 0 ? sc.Close[sc.ArraySize - 1] : 0.0);
    sc.p_GDIFunction = DrawHudGDI;
}
\`\`\`

## 3. Account-Level Prop Guardrail (V2 Trade Stats + Account P&L)
\`\`\`cpp
#include "sierrachart.h"

SCSFExport scsf_ExamplePropGuardrail(SCStudyInterfaceRef sc)
{
    if (sc.SetDefaults)
    {
        sc.GraphName = "Example Prop Guardrail";
        sc.GraphRegion = 0;
        sc.AutoLoop = 0;
        sc.UpdateAlways = 1;
        sc.MaintainTradeStatisticsAndTradesData = 1;
        sc.DisplayStudyInputValues = 0;
        return;
    }

    n_ACSIL::s_TradeAccountDataFields acct;
    sc.GetTradeAccountData(acct, sc.SelectedTradeAccount);
    const double totalDailyPnl = acct.m_DailyProfitLoss + acct.m_OpenPositionsProfitLoss;

    n_ACSIL::s_TradeStatistics stats;
    sc.GetTradeStatisticsForSymbolV2(n_ACSIL::STATS_TYPE_DAILY_ALL_TRADES, stats);
    const int tradesToday = stats.TotalFlatToFlatTrades;
    (void)totalDailyPnl;
    (void)tradesToday;
}
\`\`\`
`
