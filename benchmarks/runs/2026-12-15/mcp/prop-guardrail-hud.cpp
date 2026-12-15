#include "sierrachart.h"
#include <algorithm>
#include <cmath>

SCDLLName("Bench_PropGuardrail")

SCSFExport scsf_BenchPropGuardrail(SCStudyInterfaceRef sc)
{
	SCInputRef Input_MaxDailyLoss = sc.Input[0];
	SCInputRef Input_MaxDailyTrades = sc.Input[1];
	SCInputRef Input_CooldownMinutes = sc.Input[2];
	SCInputRef Input_HorizontalPos = sc.Input[3];
	SCInputRef Input_VerticalPos = sc.Input[4];

	if (sc.SetDefaults)
	{
		sc.GraphName = "Prop Guardrail HUD";
		sc.StudyDescription = "Account-level daily P&L, trade count, and loss cooldown guardrail HUD.";
		sc.GraphRegion = 0;
		sc.AutoLoop = 0;
		sc.UpdateAlways = 1;
		sc.MaintainTradeStatisticsAndTradesData = 1;

		Input_MaxDailyLoss.Name = "Max Daily Loss ($)";
		Input_MaxDailyLoss.SetDouble(1000.0);
		Input_MaxDailyLoss.SetDoubleLimits(1.0, 1000000.0);

		Input_MaxDailyTrades.Name = "Max Daily Flat-to-Flat Trades";
		Input_MaxDailyTrades.SetInt(6);
		Input_MaxDailyTrades.SetIntLimits(1, 500);

		Input_CooldownMinutes.Name = "Post-Loss Cooldown (Minutes)";
		Input_CooldownMinutes.SetInt(15);
		Input_CooldownMinutes.SetIntLimits(0, 240);

		Input_HorizontalPos.Name = "HUD Horizontal Position (1-150)";
		Input_HorizontalPos.SetInt(5);
		Input_HorizontalPos.SetIntLimits(1, 150);

		Input_VerticalPos.Name = "HUD Vertical Position (0-100)";
		Input_VerticalPos.SetInt(92);
		Input_VerticalPos.SetIntLimits(0, 100);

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

	if (sc.ArraySize <= 0)
		return;

	n_ACSIL::s_TradeAccountDataFields AccountData;
	double DailyRealizedPnL = 0.0;
	double OpenPnL = 0.0;
	if (sc.GetTradeAccountData(AccountData, sc.SelectedTradeAccount) != 0)
	{
		DailyRealizedPnL = AccountData.m_DailyProfitLoss;
		OpenPnL = AccountData.m_OpenPositionsProfitLoss;
	}
	const double TotalDailyPnL = DailyRealizedPnL + OpenPnL;

	n_ACSIL::s_TradeStatistics DailyStats;
	sc.GetTradeStatisticsForSymbolV2(n_ACSIL::STATS_TYPE_DAILY_ALL_TRADES, DailyStats);

	const int TradesTaken = DailyStats.TotalFlatToFlatTrades;
	const double LastTradePnL = DailyStats.LastTradeProfitLoss;
	const SCDateTime LastExitTime = DailyStats.LastExitDateTime;

	const double MaxDailyLoss = (std::max)(0.0, Input_MaxDailyLoss.GetDouble());
	const int MaxDailyTrades = (std::max)(1, Input_MaxDailyTrades.GetInt());
	const int CooldownMinutes = (std::max)(0, Input_CooldownMinutes.GetInt());
	const double CooldownSeconds = static_cast<double>(CooldownMinutes) * 60.0;

	double RemainingCooldownSec = 0.0;
	if (CooldownSeconds > 0.0 && TradesTaken > 0 && LastTradePnL < 0.0 && !LastExitTime.IsUnset())
	{
		const SCDateTime Now = sc.GetCurrentDateTime();
		const double ElapsedSec = static_cast<double>(
			Now.AsSecondsSinceBaseDate() - LastExitTime.AsSecondsSinceBaseDate());
		RemainingCooldownSec = (std::max)(0.0, CooldownSeconds - (std::max)(0.0, ElapsedSec));
	}

	const bool IsLockout = (TotalDailyPnL <= -MaxDailyLoss) || (TradesTaken >= MaxDailyTrades);
	const bool IsCooldown = (!IsLockout) && (RemainingCooldownSec > 0.0);

	const char* StatusText = "OK";
	COLORREF StatusColor = RGB(80, 220, 120);
	if (IsLockout)
	{
		StatusText = "LOCKOUT";
		StatusColor = RGB(240, 80, 80);
	}
	else if (IsCooldown)
	{
		StatusText = "COOLDOWN";
		StatusColor = RGB(245, 190, 65);
	}

	SCString HudText;
	if (IsCooldown)
	{
		const int RemTotalSec = static_cast<int>(std::ceil(RemainingCooldownSec));
		const int RemMin = RemTotalSec / 60;
		const int RemSec = RemTotalSec % 60;
		HudText.Format(
			"PROP GUARDRAIL | Status: %s (%02d:%02d) | Daily PnL: $%.2f (Real: $%.2f Open: $%.2f) | Trades: %d/%d",
			StatusText, RemMin, RemSec, TotalDailyPnL, DailyRealizedPnL, OpenPnL, TradesTaken, MaxDailyTrades);
	}
	else
	{
		HudText.Format(
			"PROP GUARDRAIL | Status: %s | Daily PnL: $%.2f (Real: $%.2f Open: $%.2f) | Trades: %d/%d",
			StatusText, TotalDailyPnL, DailyRealizedPnL, OpenPnL, TradesTaken, MaxDailyTrades);
	}

	s_UseTool Tool;
	Tool.Clear();
	Tool.ChartNumber = sc.ChartNumber;
	Tool.Region = sc.GraphRegion;
	Tool.DrawingType = DRAWING_TEXT;
	Tool.AddMethod = UTAM_ADD_OR_ADJUST;
	if (r_HudLineNumber != 0)
		Tool.LineNumber = r_HudLineNumber;

	Tool.UseRelativeVerticalValues = 1;
	Tool.BeginDateTime = SCDateTime::DAYS(Input_HorizontalPos.GetInt());
	Tool.BeginValue = static_cast<t_ChartArrayDataType>(Input_VerticalPos.GetInt());
	Tool.Color = StatusColor;
	Tool.FontBackColor = RGB(20, 22, 28);
	Tool.FontFace = "Consolas";
	Tool.FontSize = 10;
	Tool.FontBold = 1;
	Tool.TransparentLabelBackground = 0;
	Tool.TextAlignment = DT_LEFT | DT_TOP;
	Tool.Text = HudText;

	if (sc.UseTool(Tool) != 0)
		r_HudLineNumber = Tool.LineNumber;
}
