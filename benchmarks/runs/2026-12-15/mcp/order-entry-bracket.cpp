#include "sierrachart.h"
#include <algorithm>

SCDLLName("Bench_BracketEntry")

SCSFExport scsf_BenchBracketEntry(SCStudyInterfaceRef sc)
{
	SCSubgraphRef Subgraph_Ema = sc.Subgraph[0];
	SCSubgraphRef Subgraph_BuySignal = sc.Subgraph[1];

	SCInputRef Input_EmaLength = sc.Input[0];
	SCInputRef Input_OrderQty = sc.Input[1];
	SCInputRef Input_TargetTicks = sc.Input[2];
	SCInputRef Input_StopTicks = sc.Input[3];
	SCInputRef Input_RthStartTime = sc.Input[4];
	SCInputRef Input_RthEndTime = sc.Input[5];
	SCInputRef Input_SendLiveOrders = sc.Input[6];

	if (sc.SetDefaults)
	{
		sc.GraphName = "Session-Gated Bracket Entry";
		sc.StudyDescription = "RTH-gated long market entry with attached bracket offsets on Close crossing above 20 EMA.";
		sc.GraphRegion = 0;
		sc.AutoLoop = 1;

		sc.AllowMultipleEntriesInSameDirection = false;
		sc.MaximumPositionAllowed = 1;
		sc.SendOrdersToTradeService = false;
		sc.SupportReversals = false;
		sc.AllowOppositeEntryWithOpposingPositionOrOrders = false;
		sc.SupportAttachedOrdersForTrading = true;

		Subgraph_Ema.Name = "EMA 20";
		Subgraph_Ema.DrawStyle = DRAWSTYLE_LINE;
		Subgraph_Ema.PrimaryColor = RGB(70, 185, 255);
		Subgraph_Ema.LineWidth = 2;

		Subgraph_BuySignal.Name = "Long Entry";
		Subgraph_BuySignal.DrawStyle = DRAWSTYLE_ARROW_UP;
		Subgraph_BuySignal.PrimaryColor = RGB(60, 220, 110);
		Subgraph_BuySignal.LineWidth = 3;
		Subgraph_BuySignal.DrawZeros = false;

		Input_EmaLength.Name = "EMA Length";
		Input_EmaLength.SetInt(20);
		Input_EmaLength.SetIntLimits(2, 500);

		Input_OrderQty.Name = "Order Quantity";
		Input_OrderQty.SetInt(1);
		Input_OrderQty.SetIntLimits(1, 100);

		Input_TargetTicks.Name = "Take Profit Offset (Ticks)";
		Input_TargetTicks.SetInt(20);
		Input_TargetTicks.SetIntLimits(1, 1000);

		Input_StopTicks.Name = "Stop Loss Offset (Ticks)";
		Input_StopTicks.SetInt(12);
		Input_StopTicks.SetIntLimits(1, 1000);

		Input_RthStartTime.Name = "Entry Window Start";
		Input_RthStartTime.SetTime(SCDateTime::HMSToTime(9, 35, 0));

		Input_RthEndTime.Name = "Entry Window End";
		Input_RthEndTime.SetTime(SCDateTime::HMSToTime(15, 30, 0));

		Input_SendLiveOrders.Name = "Send Orders To Trade Service";
		Input_SendLiveOrders.SetYesNo(0);

		return;
	}

	const int EmaLength = (std::max)(2, Input_EmaLength.GetInt());
	sc.ExponentialMovAvg(sc.Close, Subgraph_Ema, sc.Index, EmaLength);

	// Sync order routing settings with user inputs.
	const int OrderQty = (std::max)(1, Input_OrderQty.GetInt());
	sc.MaximumPositionAllowed = static_cast<double>(OrderQty);
	sc.SendOrdersToTradeService = (Input_SendLiveOrders.GetYesNo() != 0);

	// Never submit orders during full recalculation or before EMA warmup.
	if (sc.IsFullRecalculation)
		return;

	if (sc.Index < EmaLength || sc.Index < sc.ArraySize - 1)
		return;

	// Evaluate the most recently closed bar (sc.Index - 1) once per bar to prevent intra-bar re-firing.
	const int SignalBar = sc.Index - 1;
	if (SignalBar < 1)
		return;

	int& r_LastEvaluatedBar = sc.GetPersistentInt(1);
	if (r_LastEvaluatedBar == SignalBar)
		return;
	r_LastEvaluatedBar = SignalBar;

	// Gate entries to configured RTH window.
	const int BarTimeSec = sc.BaseDateTimeIn[SignalBar].GetTimeInSeconds();
	const int WindowStartSec = Input_RthStartTime.GetTime();
	const int WindowEndSec = Input_RthEndTime.GetTime();
	if (BarTimeSec < WindowStartSec || BarTimeSec > WindowEndSec)
		return;

	// Check current position; only enter when completely flat with no working orders.
	s_SCPositionData PositionData;
	sc.GetTradePosition(PositionData);
	if (PositionData.PositionQuantity != 0.0 || PositionData.WorkingOrdersExist != 0)
		return;

	// Check bullish crossover of Close above EMA on the closed signal bar.
	const bool CrossedAboveEma = (sc.Close[SignalBar - 1] <= Subgraph_Ema[SignalBar - 1])
		&& (sc.Close[SignalBar] > Subgraph_Ema[SignalBar]);

	if (!CrossedAboveEma)
		return;

	const int TargetTicks = (std::max)(1, Input_TargetTicks.GetInt());
	const int StopTicks = (std::max)(1, Input_StopTicks.GetInt());

	s_SCNewOrder NewOrder;
	NewOrder.OrderQuantity = static_cast<double>(OrderQty);
	NewOrder.OrderType = SCT_ORDERTYPE_MARKET;
	NewOrder.TimeInForce = SCT_TIF_DAY;
	NewOrder.AttachedOrderTarget1Type = SCT_ORDERTYPE_LIMIT;
	NewOrder.Target1Offset = static_cast<double>(TargetTicks) * sc.TickSize;
	NewOrder.AttachedOrderStop1Type = SCT_ORDERTYPE_STOP;
	NewOrder.Stop1Offset = static_cast<double>(StopTicks) * sc.TickSize;

	const double Result = sc.BuyEntry(NewOrder);
	if (Result > 0.0)
	{
		Subgraph_BuySignal[SignalBar] = sc.Low[SignalBar] - (2.0 * sc.TickSize);
	}
}
