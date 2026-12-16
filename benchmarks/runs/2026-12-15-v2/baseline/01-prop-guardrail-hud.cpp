#include "sierrachart.h"
#include <cmath>

SCDLLName("Bench01_PropGuardrail")

SCSFExport scsf_Bench01PropGuardrail(SCStudyInterfaceRef sc)
{
    SCInputRef Input_MaxDailyLoss = sc.Input[0];
    SCInputRef Input_MaxTradesPerDay = sc.Input[1];
    SCInputRef Input_CooldownMinutes = sc.Input[2];
    SCInputRef Input_HudPosX = sc.Input[3];
    SCInputRef Input_HudPosY = sc.Input[4];
    SCInputRef Input_FontSize = sc.Input[5];

    if (sc.SetDefaults)
    {
        sc.GraphName = "Prop Guardrail HUD";
        sc.StudyDescription = "Account-level prop trading guardrail HUD tracking daily P&L, flat-to-flat trades, and post-loss cooldown.";
        sc.GraphRegion = 0;
        sc.AutoLoop = 0;
        sc.UpdateAlways = 1;
        sc.MaintainTradeStatisticsAndTradesData = 1;

        Input_MaxDailyLoss.Name = "Max Daily Loss ($)";
        Input_MaxDailyLoss.SetFloat(500.0f);
        Input_MaxDailyLoss.SetFloatLimits(1.0f, 1000000.0f);

        Input_MaxTradesPerDay.Name = "Max Trades Per Day";
        Input_MaxTradesPerDay.SetInt(5);
        Input_MaxTradesPerDay.SetIntLimits(1, 500);

        Input_CooldownMinutes.Name = "Post-Loss Cooldown (Minutes)";
        Input_CooldownMinutes.SetInt(15);
        Input_CooldownMinutes.SetIntLimits(0, 1440);

        Input_HudPosX.Name = "HUD Horizontal Position (%)";
        Input_HudPosX.SetInt(2);
        Input_HudPosX.SetIntLimits(1, 95);

        Input_HudPosY.Name = "HUD Vertical Position (%)";
        Input_HudPosY.SetInt(95);
        Input_HudPosY.SetIntLimits(5, 99);

        Input_FontSize.Name = "HUD Font Size";
        Input_FontSize.SetInt(10);
        Input_FontSize.SetIntLimits(6, 28);

        return;
    }

    const int kHudLineNumber = 90101;

    if (sc.LastCallToFunction)
    {
        sc.DeleteACSChartDrawing(sc.ChartNumber, TOOL_DELETE_CHARTDRAWING, kHudLineNumber);
        return;
    }

    if (sc.HideStudy)
    {
        sc.DeleteACSChartDrawing(sc.ChartNumber, TOOL_DELETE_CHARTDRAWING, kHudLineNumber);
        return;
    }

    // Persistent tracking for daily rollover and last closed trade fallback
    int& pLastTradingDay = sc.GetPersistentInt(0);
    int& pLastFlatTradeCount = sc.GetPersistentInt(1);
    double& pLastTradePnL = sc.GetPersistentDouble(0);
    SCDateTime& pLastExitDateTime = sc.GetPersistentSCDateTime(0);

    int currentTradingDay = 0;
    if (sc.ArraySize > 0)
        currentTradingDay = sc.GetTradingDayDate(sc.BaseDateTimeIn[sc.ArraySize - 1]);
    else
        currentTradingDay = sc.GetTradingDayDate(sc.CurrentSystemDateTime);

    if (pLastTradingDay != currentTradingDay)
    {
        pLastTradingDay = currentTradingDay;
        pLastFlatTradeCount = 0;
        pLastTradePnL = 0.0;
        pLastExitDateTime.Clear();
    }

    // (1) Whole-account daily realized + open P&L for the chart's selected trade account
    n_ACSIL::s_TradeAccountDataFields AccountData;
    const int accountDataOk = sc.GetTradeAccountData(AccountData, sc.SelectedTradeAccount);

    double dailyRealizedPnL = 0.0;
    double openPnL = 0.0;
    if (accountDataOk)
    {
        dailyRealizedPnL = AccountData.m_DailyProfitLoss;
        openPnL = AccountData.m_OpenPositionsProfitLoss;
    }
    const double totalDailyPnL = dailyRealizedPnL + openPnL;

    // (2) Daily trade statistics using Sierra Chart V2 API
    s_ACSTradeStatistics DailyStats;
    const int statsOk = sc.GetTradeStatisticsForSymbolV2(1, DailyStats);

    int flatToFlatTrades = 0;
    double lastTradePnL = pLastTradePnL;
    SCDateTime lastExitTime = pLastExitDateTime;

    if (statsOk)
    {
        flatToFlatTrades = DailyStats.TotalFlatToFlatTrades;
        if (flatToFlatTrades > 0)
        {
            lastTradePnL = DailyStats.LastTradeProfitLoss;
        }
    }

    // Retrieve exact last exit timestamp from trade list when available
    const int tradeListSize = sc.GetTradeListSize();
    if (tradeListSize > 0)
    {
        s_ACSTrade LastTrade;
        if (sc.GetTradeListEntry(tradeListSize - 1, LastTrade))
        {
            const int exitDay = sc.GetTradingDayDate(LastTrade.CloseDateTime);
            if (exitDay == currentTradingDay && LastTrade.CloseDateTime > 0.0)
            {
                lastExitTime = LastTrade.CloseDateTime;
                if (!statsOk)
                    lastTradePnL = LastTrade.TradeProfitLoss;
            }
        }
    }

    // Fallback: stamp current clock if flat-to-flat trade count incremented and exit time is unset
    if (flatToFlatTrades > pLastFlatTradeCount)
    {
        pLastFlatTradeCount = flatToFlatTrades;
        pLastTradePnL = lastTradePnL;
        if (lastExitTime <= 0.0)
            lastExitTime = sc.CurrentSystemDateTime;
        pLastExitDateTime = lastExitTime;
    }
    else if (lastExitTime > pLastExitDateTime)
    {
        pLastExitDateTime = lastExitTime;
        pLastTradePnL = lastTradePnL;
    }

    // (3) Evaluate prop guardrail rules
    const double maxDailyLoss = static_cast<double>(Input_MaxDailyLoss.GetFloat());
    const int maxTradesPerDay = Input_MaxTradesPerDay.GetInt();
    const int cooldownMinutes = Input_CooldownMinutes.GetInt();

    const bool lossLimitHit = (totalDailyPnL <= -maxDailyLoss);
    const bool tradeLimitHit = (flatToFlatTrades >= maxTradesPerDay);

    bool inCooldown = false;
    int cooldownRemainingSec = 0;
    if (!lossLimitHit && !tradeLimitHit && cooldownMinutes > 0 && flatToFlatTrades > 0 && lastTradePnL < 0.0 && lastExitTime > 0.0)
    {
        const SCDateTime nowDt = sc.GetCurrentDateTime();
        const double elapsedSeconds = (nowDt - lastExitTime).GetAsDouble() * 86400.0;
        const double cooldownTotalSeconds = static_cast<double>(cooldownMinutes) * 60.0;
        if (elapsedSeconds >= 0.0 && elapsedSeconds < cooldownTotalSeconds)
        {
            inCooldown = true;
            cooldownRemainingSec = static_cast<int>(std::ceil(cooldownTotalSeconds - elapsedSeconds));
        }
    }

    SCString statusText = "OK";
    COLORREF statusColor = RGB(80, 220, 120);

    if (lossLimitHit || tradeLimitHit)
    {
        statusText = "LOCKOUT";
        statusColor = RGB(255, 85, 85);
    }
    else if (inCooldown)
    {
        statusText = "COOLDOWN";
        statusColor = RGB(255, 200, 70);
    }

    // (4) Pure-ASCII on-chart HUD text box
    SCString hudText;
    if (inCooldown)
    {
        const int remMin = cooldownRemainingSec / 60;
        const int remSec = cooldownRemainingSec % 60;
        hudText.Format(
            "PROP GUARDRAIL | ACCT: %s\n"
            "DAY PNL: %+.2f (REAL: %+.2f OPEN: %+.2f)\n"
            "TRADES: %d/%d | LAST: %+.2f\n"
            "STATUS: %s (%02d:%02d)",
            sc.SelectedTradeAccount.GetChars(),
            totalDailyPnL,
            dailyRealizedPnL,
            openPnL,
            flatToFlatTrades,
            maxTradesPerDay,
            lastTradePnL,
            statusText.GetChars(),
            remMin,
            remSec);
    }
    else
    {
        hudText.Format(
            "PROP GUARDRAIL | ACCT: %s\n"
            "DAY PNL: %+.2f (REAL: %+.2f OPEN: %+.2f)\n"
            "TRADES: %d/%d | LAST: %+.2f\n"
            "STATUS: %s",
            sc.SelectedTradeAccount.GetChars(),
            totalDailyPnL,
            dailyRealizedPnL,
            openPnL,
            flatToFlatTrades,
            maxTradesPerDay,
            lastTradePnL,
            statusText.GetChars());
    }

    s_UseTool Tool;
    Tool.Clear();
    Tool.ChartNumber = sc.ChartNumber;
    Tool.DrawingType = DRAWING_TEXT;
    Tool.Region = 0;
    Tool.LineNumber = kHudLineNumber;
    Tool.AddMethod = UTAM_ADD_OR_ADJUST;
    Tool.UseRelativeVerticalValues = 1;
    Tool.BeginDateTime = static_cast<double>(Input_HudPosX.GetInt());
    Tool.BeginValue = static_cast<float>(Input_HudPosY.GetInt());
    Tool.Color = statusColor;
    Tool.FontBackColor = RGB(18, 22, 28);
    Tool.TransparentLabelBackground = 0;
    Tool.FontBold = 1;
    Tool.FontSize = Input_FontSize.GetInt();
    Tool.FontFace = "Consolas";
    Tool.TextAlignment = DT_LEFT | DT_TOP;
    Tool.Text = hudText;

    sc.UseTool(Tool);
}
