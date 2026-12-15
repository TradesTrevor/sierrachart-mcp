#include "sierrachart.h"

#include <algorithm>

SCDLLName("Bench_PropGuardrail")

SCSFExport scsf_BenchPropGuardrail(SCStudyInterfaceRef sc)
{
    SCInputRef Input_MaxDailyLoss = sc.Input[0];
    SCInputRef Input_MaxDailyTrades = sc.Input[1];
    SCInputRef Input_CooldownMinutes = sc.Input[2];
    SCInputRef Input_HudVerticalPct = sc.Input[3];

    if (sc.SetDefaults)
    {
        sc.GraphName = "Bench Prop Guardrail HUD";
        sc.AutoLoop = 0;
        sc.GraphRegion = 0;
        sc.UpdateAlways = 1;
        sc.MaintainTradeStatisticsAndTradesData = 1;

        Input_MaxDailyLoss.Name = "Max Daily Loss (Currency, Positive)";
        Input_MaxDailyLoss.SetFloat(1000.0f);
        Input_MaxDailyLoss.SetFloatLimits(0.0f, 1000000.0f);

        Input_MaxDailyTrades.Name = "Max Daily Flat-to-Flat Trades";
        Input_MaxDailyTrades.SetInt(5);
        Input_MaxDailyTrades.SetIntLimits(1, 1000);

        Input_CooldownMinutes.Name = "Loss Cooldown (Minutes)";
        Input_CooldownMinutes.SetInt(15);
        Input_CooldownMinutes.SetIntLimits(0, 1440);

        Input_HudVerticalPct.Name = "HUD Vertical Position (%)";
        Input_HudVerticalPct.SetFloat(94.0f);
        Input_HudVerticalPct.SetFloatLimits(5.0f, 98.0f);

        return;
    }

    if (sc.ArraySize <= 0)
        return;

    // 1. Read whole-account daily realized + open P&L
    n_ACSIL::s_TradeAccountDataFields AccountData;
    sc.GetTradeAccountData(AccountData, sc.SelectedTradeAccount);
    const double DailyRealizedPnL = AccountData.m_DailyProfitLoss;
    const double OpenPositionsPnL = AccountData.m_OpenPositionsProfitLoss;
    const double TotalDailyPnL = DailyRealizedPnL + OpenPositionsPnL;

    // 2. Read daily trade statistics via V2 API
    s_ACSTradeStatistics DailyStats;
    const bool IsSimulated = (sc.GlobalTradeSimulationIsOn != 0);
    sc.GetTradeStatisticsForSymbolV2(IsSimulated, STATS_TYPE_DAILY_ALL_TRADES, DailyStats);

    const int TradeCount = DailyStats.TotalFlatToFlatTrades;
    const double LastTradePnL = DailyStats.LastTradeProfitLoss;
    const SCDateTime LastExitTime = DailyStats.LastExitDateTime;

    // 3. Evaluate lockout and loss cooldown state
    const double MaxDailyLoss = static_cast<double>(Input_MaxDailyLoss.GetFloat());
    const int MaxDailyTrades = Input_MaxDailyTrades.GetInt();
    const double CooldownSeconds = static_cast<double>(Input_CooldownMinutes.GetInt()) * 60.0;

    bool IsLockout = false;
    if (MaxDailyLoss > 0.0 && TotalDailyPnL <= -MaxDailyLoss)
        IsLockout = true;
    if (TradeCount >= MaxDailyTrades)
        IsLockout = true;

    double RemainingCooldownSec = 0.0;
    if (!IsLockout && TradeCount > 0 && LastTradePnL < 0.0 && CooldownSeconds > 0.0 && !LastExitTime.IsUnset())
    {
        const SCDateTime Now = sc.GetCurrentDateTime();
        const double ElapsedSeconds = (Now.GetAsDouble() - LastExitTime.GetAsDouble()) * 86400.0;
        const double ClampedElapsed = (std::max)(0.0, ElapsedSeconds);
        RemainingCooldownSec = (std::max)(0.0, CooldownSeconds - ClampedElapsed);
    }

    SCString StatusText;
    COLORREF TextColor = RGB(140, 235, 160);
    if (IsLockout)
    {
        StatusText = "LOCKOUT";
        TextColor = RGB(255, 95, 95);
    }
    else if (RemainingCooldownSec > 0.0)
    {
        const int TotalRemSec = static_cast<int>(RemainingCooldownSec + 0.5);
        const int RemMin = TotalRemSec / 60;
        const int RemSec = TotalRemSec % 60;
        StatusText.Format("COOLDOWN (%02d:%02d)", RemMin, RemSec);
        TextColor = RGB(255, 200, 80);
    }
    else
    {
        StatusText = "OK";
    }

    // 4. Draw pure-ASCII on-chart HUD label
    s_UseTool HudTool;
    HudTool.Clear();
    HudTool.ChartNumber = sc.ChartNumber;
    HudTool.DrawingType = DRAWING_TEXT;
    HudTool.Region = sc.GraphRegion;
    HudTool.LineNumber = 778801;
    HudTool.AddMethod = UTAM_ADD_OR_ADJUST;
    HudTool.UseRelativeVerticalValues = 1;
    HudTool.BeginDateTime = sc.BaseDateTimeIn[sc.ArraySize - 1];
    HudTool.BeginValue = static_cast<double>(Input_HudVerticalPct.GetFloat());
    HudTool.Color = TextColor;
    HudTool.FontBackColor = RGB(18, 22, 28);
    HudTool.TransparentLabelBackground = 0;
    HudTool.FontBold = 1;
    HudTool.FontSize = 10;
    HudTool.TextAlignment = DT_TOP | DT_RIGHT;
    HudTool.AddAsUserDrawnDrawing = 0;
    HudTool.Text.Format(
        "ACCT PnL: %+.2f (Real: %+.2f Open: %+.2f) | Trades: %d/%d | Status: %s",
        TotalDailyPnL,
        DailyRealizedPnL,
        OpenPositionsPnL,
        TradeCount,
        MaxDailyTrades,
        StatusText.GetChars()
    );

    sc.UseTool(HudTool);
}
