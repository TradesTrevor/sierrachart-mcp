#include "sierrachart.h"
#include <cmath>
#include <cstdint>

SCDLLName("Bench01_PropGuardrail")

SCSFExport scsf_Bench01PropGuardrail(SCStudyInterfaceRef sc)
{
    SCInputRef Input_MaxDailyLoss = sc.Input[0];
    SCInputRef Input_MaxTradesPerDay = sc.Input[1];
    SCInputRef Input_PostLossCooldownMin = sc.Input[2];
    SCInputRef Input_HudHorizPos = sc.Input[3];
    SCInputRef Input_HudVertPos = sc.Input[4];
    SCInputRef Input_HudFontSize = sc.Input[5];

    const int kHudLineNumberKey = 1;

    if (sc.SetDefaults)
    {
        sc.GraphName = "Prop Guardrail HUD";
        sc.StudyDescription = "Account-level daily loss, trade count, and post-loss cooldown guardrail HUD.";
        sc.AutoLoop = 0;
        sc.GraphRegion = 0;
        sc.UpdateAlways = 1;
        sc.MaintainTradeStatisticsAndTradesData = 1;

        Input_MaxDailyLoss.Name = "Max Daily Loss ($)";
        Input_MaxDailyLoss.SetFloat(1000.0f);
        Input_MaxDailyLoss.SetFloatLimits(1.0f, 1000000.0f);

        Input_MaxTradesPerDay.Name = "Max Trades Per Day";
        Input_MaxTradesPerDay.SetInt(5);
        Input_MaxTradesPerDay.SetIntLimits(1, 500);

        Input_PostLossCooldownMin.Name = "Post-Loss Cooldown (Minutes)";
        Input_PostLossCooldownMin.SetInt(15);
        Input_PostLossCooldownMin.SetIntLimits(0, 1440);

        Input_HudHorizPos.Name = "HUD Horizontal Position (1-150)";
        Input_HudHorizPos.SetInt(2);
        Input_HudHorizPos.SetIntLimits(1, 150);

        Input_HudVertPos.Name = "HUD Vertical Position (1-100)";
        Input_HudVertPos.SetInt(92);
        Input_HudVertPos.SetIntLimits(1, 100);

        Input_HudFontSize.Name = "HUD Font Size";
        Input_HudFontSize.SetInt(10);
        Input_HudFontSize.SetIntLimits(6, 24);

        return;
    }

    int& hudLineNumber = sc.GetPersistentInt(kHudLineNumberKey);

    if (sc.LastCallToFunction)
    {
        if (hudLineNumber > 0)
        {
            sc.DeleteACSChartDrawing(sc.ChartNumber, TOOL_DELETE_CHARTDRAWING, hudLineNumber);
            hudLineNumber = 0;
        }
        return;
    }

    if (sc.HideStudy)
    {
        if (hudLineNumber > 0)
        {
            sc.DeleteACSChartDrawing(sc.ChartNumber, TOOL_DELETE_CHARTDRAWING, hudLineNumber);
            hudLineNumber = 0;
        }
        return;
    }

    if (sc.ArraySize <= 0)
        return;

    const double maxDailyLoss = std::fabs(static_cast<double>(Input_MaxDailyLoss.GetFloat()));
    const int maxTradesPerDay = Input_MaxTradesPerDay.GetInt();
    const int cooldownMinutes = Input_PostLossCooldownMin.GetInt();

    // 1. Read whole-account daily realized + open P&L for the chart's selected trade account.
    n_ACSIL::s_TradeAccountDataFields accountData;
    bool hasAccountData = false;
    if (!sc.SelectedTradeAccount.IsEmpty())
    {
        hasAccountData = (sc.GetTradeAccountData(accountData, sc.SelectedTradeAccount) != 0);
    }

    const double dailyRealizedPnL = hasAccountData ? accountData.m_DailyProfitLoss : 0.0;
    const double openPositionsPnL = hasAccountData ? accountData.m_OpenPositionsProfitLoss : 0.0;
    const double totalDailyPnL = dailyRealizedPnL + openPositionsPnL;

    // 2. Read daily trade statistics using Sierra's V2 trade statistics API.
    n_ACSIL::s_TradeStatistics dailyStats;
    const bool hasStats = (sc.GetTradeStatisticsForSymbolV2(
        n_ACSIL::STATS_TYPE_DAILY_ALL_TRADES, dailyStats) != 0);

    const int flatToFlatTrades = hasStats ? dailyStats.TotalFlatToFlatTrades : 0;
    const double lastTradePnL = hasStats ? dailyStats.LastTradeProfitLoss : 0.0;
    const SCDateTime lastExitDateTime = hasStats ? dailyStats.LastExitDateTime : SCDateTime();

    // 3. Evaluate guardrails: max daily loss, max trades per day, post-loss cooldown.
    const bool lossLimitHit = hasAccountData && (totalDailyPnL <= -maxDailyLoss);
    const bool maxTradesHit = (flatToFlatTrades >= maxTradesPerDay);

    bool inCooldown = false;
    int64_t cooldownRemainingSec = 0;
    if (cooldownMinutes > 0 && hasStats && flatToFlatTrades > 0
        && lastTradePnL < 0.0 && !lastExitDateTime.IsUnset())
    {
        const SCDateTime nowDateTime = sc.GetCurrentDateTime();
        if (!nowDateTime.IsUnset())
        {
            const int64_t elapsedSec =
                nowDateTime.AsSecondsSinceBaseDate() - lastExitDateTime.AsSecondsSinceBaseDate();
            const int64_t cooldownTotalSec = static_cast<int64_t>(cooldownMinutes) * 60;
            if (elapsedSec >= 0 && elapsedSec < cooldownTotalSec)
            {
                inCooldown = true;
                cooldownRemainingSec = cooldownTotalSec - elapsedSec;
            }
        }
    }

    const char* statusText = "OK";
    uint32_t textColor = RGB(140, 240, 160);
    uint32_t backColor = RGB(18, 34, 24);

    if (lossLimitHit || maxTradesHit)
    {
        statusText = "LOCKOUT";
        textColor = RGB(255, 110, 110);
        backColor = RGB(56, 16, 16);
    }
    else if (inCooldown)
    {
        statusText = "COOLDOWN";
        textColor = RGB(255, 210, 90);
        backColor = RGB(52, 40, 12);
    }

    // 4. Format pure-ASCII HUD text.
    SCString pnlStr;
    if (hasAccountData)
        pnlStr.Format("%+.2f", totalDailyPnL);
    else
        pnlStr = "N/A";

    SCString statusLine;
    if (inCooldown && !(lossLimitHit || maxTradesHit))
    {
        const int remMin = static_cast<int>(cooldownRemainingSec / 60);
        const int remSec = static_cast<int>(cooldownRemainingSec % 60);
        statusLine.Format("STATUS: %s (%02d:%02d)", statusText, remMin, remSec);
    }
    else if (lossLimitHit && maxTradesHit)
    {
        statusLine.Format("STATUS: %s (LOSS+TRADES)", statusText);
    }
    else if (lossLimitHit)
    {
        statusLine.Format("STATUS: %s (MAX LOSS)", statusText);
    }
    else if (maxTradesHit)
    {
        statusLine.Format("STATUS: %s (MAX TRADES)", statusText);
    }
    else
    {
        statusLine.Format("STATUS: %s", statusText);
    }

    SCString hudText;
    hudText.Format(
        "PROP GUARDRAIL | ACCT: %s\n"
        "DAILY PNL: $%s (RLZ %+.2f | OPN %+.2f)\n"
        "TRADES: %d/%d | LAST: %+.2f\n"
        "%s",
        sc.SelectedTradeAccount.IsEmpty() ? "NONE" : sc.SelectedTradeAccount.GetChars(),
        pnlStr.GetChars(),
        dailyRealizedPnL,
        openPositionsPnL,
        flatToFlatTrades,
        maxTradesPerDay,
        lastTradePnL,
        statusLine.GetChars());

    if (hudLineNumber > 0 && sc.ChartDrawingExists(sc.ChartNumber, hudLineNumber) == 0)
        hudLineNumber = 0;

    s_UseTool tool;
    tool.Clear();
    tool.ChartNumber = sc.ChartNumber;
    tool.DrawingType = DRAWING_TEXT;
    tool.Region = sc.GraphRegion;
    tool.AddMethod = UTAM_ADD_OR_ADJUST;
    tool.UseRelativeVerticalValues = 1;
    tool.BeginDateTime = SCDateTime(Input_HudHorizPos.GetInt(), 0);
    tool.BeginValue = static_cast<double>(Input_HudVertPos.GetInt());
    tool.Color = textColor;
    tool.FontBackColor = backColor;
    tool.TransparentLabelBackground = 0;
    tool.FontFace = "Consolas";
    tool.FontSize = Input_HudFontSize.GetInt();
    tool.FontBold = 1;
    tool.TextAlignment = DT_LEFT | DT_TOP;
    tool.ReverseTextColor = 0;
    tool.DrawUnderneathMainGraph = 0;
    tool.Text = hudText;

    if (hudLineNumber > 0)
        tool.LineNumber = hudLineNumber;

    if (sc.UseTool(tool) > 0)
        hudLineNumber = tool.LineNumber;
}
