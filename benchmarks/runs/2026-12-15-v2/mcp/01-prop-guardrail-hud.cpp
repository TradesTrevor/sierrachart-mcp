#include "sierrachart.h"
#include <cmath>

SCDLLName("Bench01_PropGuardrail")

SCSFExport scsf_Bench01PropGuardrail(SCStudyInterfaceRef sc)
{
    SCInputRef Input_MaxDailyLossDollars = sc.Input[0];
    SCInputRef Input_MaxTradesPerDay     = sc.Input[1];
    SCInputRef Input_CooldownMinutes     = sc.Input[2];
    SCInputRef Input_HudHorizPos         = sc.Input[3];
    SCInputRef Input_HudVertPos          = sc.Input[4];

    if (sc.SetDefaults)
    {
        sc.GraphName = "Bench01 Prop Guardrail HUD";
        sc.StudyDescription = "Account-level prop guardrail HUD tracking daily realized + open P&L, V2 daily flat-to-flat trade count, and post-loss cooldown.";
        sc.GraphRegion = 0;
        sc.AutoLoop = 0;
        sc.UpdateAlways = 1;
        sc.MaintainTradeStatisticsAndTradesData = 1;

        Input_MaxDailyLossDollars.Name = "Max Daily Loss ($)";
        Input_MaxDailyLossDollars.SetDouble(1000.0);
        Input_MaxDailyLossDollars.SetDoubleLimits(1.0, 1000000.0);

        Input_MaxTradesPerDay.Name = "Max Trades Per Day";
        Input_MaxTradesPerDay.SetInt(5);
        Input_MaxTradesPerDay.SetIntLimits(1, 500);

        Input_CooldownMinutes.Name = "Post-Loss Cooldown (Minutes)";
        Input_CooldownMinutes.SetInt(15);
        Input_CooldownMinutes.SetIntLimits(0, 1440);

        Input_HudHorizPos.Name = "HUD Horizontal Position (%)";
        Input_HudHorizPos.SetInt(2);
        Input_HudHorizPos.SetIntLimits(1, 145);

        Input_HudVertPos.Name = "HUD Vertical Position (%)";
        Input_HudVertPos.SetInt(92);
        Input_HudVertPos.SetIntLimits(5, 98);

        return;
    }

    int& r_HudLineNumber = sc.GetPersistentInt(1);

    if (sc.LastCallToFunction)
    {
        if (r_HudLineNumber != 0)
        {
            sc.DeleteACSChartDrawing(sc.ChartNumber, TOOL_DELETE_CHARTDRAWING, r_HudLineNumber);
            r_HudLineNumber = 0;
        }
        return;
    }

    if (sc.IsFullRecalculation)
    {
        r_HudLineNumber = 0;
    }

    if (sc.HideStudy)
    {
        if (r_HudLineNumber != 0)
        {
            sc.DeleteACSChartDrawing(sc.ChartNumber, TOOL_DELETE_CHARTDRAWING, r_HudLineNumber);
            r_HudLineNumber = 0;
        }
        return;
    }

    if (r_HudLineNumber != 0 && sc.ChartDrawingExists(sc.ChartNumber, r_HudLineNumber) == 0)
    {
        r_HudLineNumber = 0;
    }

    const double maxDailyLossDollars = Input_MaxDailyLossDollars.GetDouble();
    const int maxTradesPerDay = Input_MaxTradesPerDay.GetInt();
    const int cooldownMinutes = Input_CooldownMinutes.GetInt();

    // 1) Read whole-account daily realized + open P&L for the selected trade account
    n_ACSIL::s_TradeAccountDataFields AccountData;
    const int accountDataOk = sc.GetTradeAccountData(AccountData, sc.SelectedTradeAccount);
    const double dailyRealizedPnL = accountDataOk ? AccountData.m_DailyProfitLoss : 0.0;
    const double openPositionsPnL = accountDataOk ? AccountData.m_OpenPositionsProfitLoss : 0.0;
    const double totalDailyPnL = dailyRealizedPnL + openPositionsPnL;

    // 2) Read V2 daily trade statistics
    n_ACSIL::s_TradeStatistics DailyStats;
    const int statsOk = sc.GetTradeStatisticsForSymbolV2(n_ACSIL::STATS_TYPE_DAILY_ALL_TRADES, DailyStats);
    const int tradesToday = statsOk ? DailyStats.TotalFlatToFlatTrades : 0;
    const double lastTradePnL = statsOk ? DailyStats.LastTradeProfitLoss : 0.0;
    const SCDateTime lastExitDateTime = statsOk ? DailyStats.LastExitDateTime : SCDateTime();

    // 3) Evaluate prop guardrails: LOCKOUT > COOLDOWN > OK
    const char* statusLabel = "OK";
    int cooldownRemainingSec = 0;
    COLORREF textColor = RGB(230, 245, 230);
    COLORREF backColor = RGB(18, 52, 28);

    const bool lossLimitBreached = (totalDailyPnL <= -std::fabs(maxDailyLossDollars));
    const bool tradeLimitBreached = (tradesToday >= maxTradesPerDay);

    if (lossLimitBreached || tradeLimitBreached)
    {
        statusLabel = "LOCKOUT";
        textColor = RGB(255, 225, 225);
        backColor = RGB(110, 22, 22);
    }
    else if (cooldownMinutes > 0 && tradesToday > 0 && lastTradePnL < 0.0 && !lastExitDateTime.IsUnset())
    {
        const SCDateTime nowDateTime = sc.GetCurrentDateTime();
        const int64_t elapsedSec = nowDateTime.AsSecondsSinceBaseDate() - lastExitDateTime.AsSecondsSinceBaseDate();
        const int64_t cooldownTotalSec = static_cast<int64_t>(cooldownMinutes) * 60;

        if (elapsedSec >= 0 && elapsedSec < cooldownTotalSec)
        {
            statusLabel = "COOLDOWN";
            cooldownRemainingSec = static_cast<int>(cooldownTotalSec - elapsedSec);
            textColor = RGB(255, 245, 200);
            backColor = RGB(115, 75, 14);
        }
    }

    // 4) Format pure-ASCII HUD text and render via s_UseTool DRAWING_TEXT
    SCString hudText;
    const char* pnlSign = (totalDailyPnL >= 0.0) ? "+" : "-";
    const double absPnL = std::fabs(totalDailyPnL);

    if (cooldownRemainingSec > 0)
    {
        const int remMin = cooldownRemainingSec / 60;
        const int remSec = cooldownRemainingSec % 60;
        hudText.Format(
            "PROP HUD | P&L: %s$%.2f | Trades: %d/%d | Status: %s (%02dm:%02ds)",
            pnlSign,
            absPnL,
            tradesToday,
            maxTradesPerDay,
            statusLabel,
            remMin,
            remSec
        );
    }
    else
    {
        hudText.Format(
            "PROP HUD | P&L: %s$%.2f | Trades: %d/%d | Status: %s",
            pnlSign,
            absPnL,
            tradesToday,
            maxTradesPerDay,
            statusLabel
        );
    }

    s_UseTool Tool;
    Tool.Clear();
    Tool.ChartNumber = sc.ChartNumber;
    Tool.DrawingType = DRAWING_TEXT;
    Tool.Region = sc.GraphRegion;
    Tool.AddMethod = UTAM_ADD_OR_ADJUST;
    Tool.UseRelativeVerticalValues = 1;
    Tool.BeginDateTime = SCDateTime(Input_HudHorizPos.GetInt(), 0);
    Tool.BeginValue = static_cast<double>(Input_HudVertPos.GetInt());
    Tool.Color = textColor;
    Tool.FontBackColor = backColor;
    Tool.TransparentLabelBackground = 0;
    Tool.ReverseTextColor = 0;
    Tool.FontFace = "Consolas";
    Tool.FontSize = 10;
    Tool.FontBold = 1;
    Tool.TextAlignment = DT_LEFT | DT_TOP;
    Tool.Text = hudText;

    if (r_HudLineNumber != 0)
    {
        Tool.LineNumber = r_HudLineNumber;
    }

    if (sc.UseTool(Tool) > 0)
    {
        r_HudLineNumber = Tool.LineNumber;
    }
}
