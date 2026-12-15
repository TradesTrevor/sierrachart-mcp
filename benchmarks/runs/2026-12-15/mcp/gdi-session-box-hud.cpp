#include "sierrachart.h"
#include <algorithm>
#include <cmath>

SCDLLName("Bench_GdiHud")

namespace
{
struct s_SessionHudState
{
	double SessionHigh = 0.0;
	double SessionLow = 0.0;
	double LastPrice = 0.0;
	SCString RowSymbol;
	SCString RowRange;
	SCString RowLast;
};

void DrawSessionHud(HWND WindowHandle, HDC DeviceContext, SCStudyInterfaceRef sc)
{
	(void)WindowHandle;
	(void)DeviceContext;

	const s_SessionHudState* State = static_cast<const s_SessionHudState*>(sc.GetPersistentPointer(1));
	if (State == nullptr)
		return;

	n_ACSIL::s_GraphicsFont Font;
	Font.m_FaceName = "Consolas";
	Font.m_Height = 14;
	Font.m_Weight = FW_SEMIBOLD;
	sc.Graphics.SetTextFont(Font);

	const int TextHeight = (std::max)(14, sc.Graphics.GetTextHeight());
	const int RowSpacing = TextHeight + 6;
	const int PadX = 12;
	const int PadY = 10;
	const int BoxWidth = 260;
	const int BoxHeight = (PadY * 2) + (RowSpacing * 3) - 4;

	n_ACSIL::s_GraphicsRectangle BoxRect;
	BoxRect.Left = sc.StudyRegionLeftCoordinate + 12;
	BoxRect.Top = sc.StudyRegionTopCoordinate + 12;
	BoxRect.Right = BoxRect.Left + BoxWidth;
	BoxRect.Bottom = BoxRect.Top + BoxHeight;

	n_ACSIL::s_GraphicsBrush FillBrush;
	FillBrush.m_BrushType = n_ACSIL::s_GraphicsBrush::BRUSH_TYPE_SOLID;
	FillBrush.m_BrushColor.SetRGB(18, 22, 30);
	sc.Graphics.SetBrush(FillBrush);

	n_ACSIL::s_GraphicsPen BorderPen;
	BorderPen.m_PenStyle = n_ACSIL::s_GraphicsPen::e_PenStyle::PEN_STYLE_SOLID;
	BorderPen.m_PenColor.SetRGB(85, 110, 145);
	BorderPen.m_Width = 1;
	sc.Graphics.SetPen(BorderPen);

	sc.Graphics.DrawRectangle(BoxRect.Left, BoxRect.Top, BoxRect.Right, BoxRect.Bottom);

	n_ACSIL::s_GraphicsColor TextColor;
	TextColor.SetRGB(230, 236, 245);
	sc.Graphics.SetTextColor(TextColor);
	sc.Graphics.SetBackgroundMode(TRANSPARENT);
	sc.Graphics.SetTextAlign(TA_LEFT | TA_TOP | TA_NOUPDATECP);

	const int TextX = BoxRect.Left + PadX;
	const int BaseY = BoxRect.Top + PadY;

	sc.Graphics.DrawTextAt(State->RowSymbol, TextX, BaseY);
	sc.Graphics.DrawTextAt(State->RowRange, TextX, BaseY + RowSpacing);
	sc.Graphics.DrawTextAt(State->RowLast, TextX, BaseY + (RowSpacing * 2));

	sc.Graphics.ResetTextAlign();
	sc.Graphics.ResetBackgroundMode();
	sc.Graphics.ResetTextColor();
	sc.Graphics.ResetTextFont();
	sc.Graphics.ResetPen();
	sc.Graphics.ResetBrush();
}
} // namespace

SCSFExport scsf_BenchGdiHud(SCStudyInterfaceRef sc)
{
	if (sc.SetDefaults)
	{
		sc.GraphName = "GDI Session Metrics HUD";
		sc.StudyDescription = "Crisp Consolas GDI HUD showing symbol, session range, and last price.";
		sc.GraphRegion = 0;
		sc.AutoLoop = 0;
		sc.UpdateAlways = 1;
		return;
	}

	s_SessionHudState* State = static_cast<s_SessionHudState*>(sc.GetPersistentPointer(1));

	if (sc.LastCallToFunction)
	{
		sc.p_GDIFunction = nullptr;
		if (State != nullptr)
		{
			delete State;
			sc.SetPersistentPointer(1, nullptr);
		}
		return;
	}

	if (sc.HideStudy)
	{
		sc.p_GDIFunction = nullptr;
		return;
	}

	if (State == nullptr)
	{
		State = new s_SessionHudState();
		sc.SetPersistentPointer(1, State);
	}

	if (sc.ArraySize > 0)
	{
		const int LastIdx = sc.ArraySize - 1;
		const int CurrentTradingDay = sc.GetTradingDayDate(sc.BaseDateTimeIn[LastIdx]);

		double SessionHigh = static_cast<double>(sc.High[LastIdx]);
		double SessionLow = static_cast<double>(sc.Low[LastIdx]);

		for (int i = LastIdx; i >= 0; --i)
		{
			if (sc.GetTradingDayDate(sc.BaseDateTimeIn[i]) != CurrentTradingDay)
				break;

			SessionHigh = (std::max)(SessionHigh, static_cast<double>(sc.High[i]));
			SessionLow = (std::min)(SessionLow, static_cast<double>(sc.Low[i]));
		}

		State->SessionHigh = SessionHigh;
		State->SessionLow = SessionLow;
		State->LastPrice = static_cast<double>(sc.Close[LastIdx]);

		const double RangePts = (std::max)(0.0, State->SessionHigh - State->SessionLow);
		State->RowSymbol.Format("SYM   : %s", sc.Symbol.GetChars());
		State->RowRange.Format("RANGE : %.2f (%.2f - %.2f)", RangePts, State->SessionLow, State->SessionHigh);
		State->RowLast.Format("LAST  : %.2f", State->LastPrice);
	}
	else
	{
		State->RowSymbol.Format("SYM   : %s", sc.Symbol.GetChars());
		State->RowRange = "RANGE : N/A";
		State->RowLast = "LAST  : N/A";
	}

	sc.p_GDIFunction = DrawSessionHud;
}
