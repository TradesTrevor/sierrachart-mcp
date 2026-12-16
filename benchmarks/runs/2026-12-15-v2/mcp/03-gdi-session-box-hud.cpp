#include "sierrachart.h"
#include <cstdio>
#include <cstring>

SCDLLName("Bench03_GdiHud")

namespace
{
    constexpr int kHudStatePtrKey = 1;

    struct s_SessionHudState
    {
        char Symbol[64] = {};
        double SessionHigh = 0.0;
        double SessionLow = 0.0;
        double SessionRange = 0.0;
        double LastPrice = 0.0;
        int ValueFormat = 2;
        bool HasData = false;
    };

    void DrawSessionHudGdi(HWND WindowHandle, HDC DeviceContext, SCStudyInterfaceRef sc)
    {
        (void)WindowHandle;
        (void)DeviceContext;

        if (sc.HideStudy)
        {
            return;
        }

        const auto* pState = static_cast<const s_SessionHudState*>(sc.GetPersistentPointer(kHudStatePtrKey));
        if (pState == nullptr || !pState->HasData)
        {
            return;
        }

        const int left   = sc.StudyRegionLeftCoordinate + 12;
        const int top    = sc.StudyRegionTopCoordinate + 12;
        const int width  = 276;
        const int height = 74;
        const int right  = left + width;
        const int bottom = top + height;

        // Dark filled background rectangle with 1px crisp border
        n_ACSIL::s_GraphicsBrush bgBrush;
        bgBrush.m_BrushType = n_ACSIL::s_GraphicsBrush::BRUSH_TYPE_SOLID;
        bgBrush.m_BrushColor.SetRGB(18, 22, 28);
        sc.Graphics.SetBrush(bgBrush);

        n_ACSIL::s_GraphicsPen borderPen;
        borderPen.m_PenStyle = n_ACSIL::s_GraphicsPen::e_PenStyle::PEN_STYLE_SOLID;
        borderPen.m_PenColor.SetRGB(85, 96, 112);
        borderPen.m_Width = 1;
        sc.Graphics.SetPen(borderPen);

        sc.Graphics.DrawRectangle(left, top, right, bottom);

        // Configure single Consolas font and transparent text background
        n_ACSIL::s_GraphicsFont font;
        font.m_FaceName = "Consolas";
        font.m_Height = 10;
        font.m_Weight = FW_NORMAL;
        sc.Graphics.SetTextFont(font);

        sc.Graphics.SetBackgroundMode(TRANSPARENT);
        sc.Graphics.SetTextAlign(TA_LEFT | TA_TOP | TA_NOUPDATECP);

        n_ACSIL::s_GraphicsColor textColor;
        textColor.SetRGB(232, 238, 245);
        sc.Graphics.SetTextColor(textColor);

        const SCString lastStr  = sc.FormatGraphValue(pState->LastPrice, pState->ValueFormat);
        const SCString highStr  = sc.FormatGraphValue(pState->SessionHigh, pState->ValueFormat);
        const SCString lowStr   = sc.FormatGraphValue(pState->SessionLow, pState->ValueFormat);
        const SCString rangeStr = sc.FormatGraphValue(pState->SessionRange, pState->ValueFormat);

        SCString row1;
        SCString row2;
        SCString row3;

        row1.Format("SYM: %-10s LAST: %s", pState->Symbol, lastStr.GetChars());
        row2.Format("HIGH: %s  LOW: %s", highStr.GetChars(), lowStr.GetChars());
        row3.Format("RANGE: %s", rangeStr.GetChars());

        const int textX = left + 10;
        sc.Graphics.DrawTextAt(row1, textX, top + 8);
        sc.Graphics.DrawTextAt(row2, textX, top + 28);
        sc.Graphics.DrawTextAt(row3, textX, top + 48);

        // Reset all modified GDI state cleanly
        sc.Graphics.ResetTextFont();
        sc.Graphics.ResetTextColor();
        sc.Graphics.ResetTextAlign();
        sc.Graphics.ResetBackgroundMode();
        sc.Graphics.ResetPen();
        sc.Graphics.ResetBrush();
    }
}

SCSFExport scsf_Bench03GdiHud(SCStudyInterfaceRef sc)
{
    if (sc.SetDefaults)
    {
        sc.GraphName = "Bench03 GDI Session Box HUD";
        sc.StudyDescription = "Renders a crisp GDI session metrics HUD panel backed by a heap-allocated persistent state struct with clean teardown.";
        sc.GraphRegion = 0;
        sc.AutoLoop = 0;
        sc.UpdateAlways = 0;
        return;
    }

    void*& r_StatePtr = sc.GetPersistentPointer(kHudStatePtrKey);

    if (sc.LastCallToFunction)
    {
        sc.p_GDIFunction = nullptr;
        auto* pState = static_cast<s_SessionHudState*>(r_StatePtr);
        if (pState != nullptr)
        {
            delete pState;
            r_StatePtr = nullptr;
        }
        return;
    }

    if (sc.HideStudy)
    {
        sc.p_GDIFunction = nullptr;
        return;
    }

    auto* pState = static_cast<s_SessionHudState*>(r_StatePtr);
    if (pState == nullptr)
    {
        pState = new s_SessionHudState();
        r_StatePtr = pState;
    }

    sc.p_GDIFunction = DrawSessionHudGdi;

    if (sc.ArraySize <= 0)
    {
        pState->HasData = false;
        return;
    }

    const int lastIdx = sc.ArraySize - 1;
    const int currentTradingDay = sc.GetTradingDayDate(sc.BaseDateTimeIn[lastIdx]);

    double sessionHigh = sc.High[lastIdx];
    double sessionLow = sc.Low[lastIdx];

    for (int i = lastIdx; i >= 0; --i)
    {
        if (sc.GetTradingDayDate(sc.BaseDateTimeIn[i]) != currentTradingDay)
        {
            break;
        }
        const double barHigh = sc.High[i];
        const double barLow = sc.Low[i];
        if (barHigh > sessionHigh)
        {
            sessionHigh = barHigh;
        }
        if (barLow < sessionLow)
        {
            sessionLow = barLow;
        }
    }

    std::snprintf(pState->Symbol, sizeof(pState->Symbol), "%s", sc.Symbol.GetChars());
    pState->SessionHigh = sessionHigh;
    pState->SessionLow = sessionLow;
    pState->SessionRange = sessionHigh - sessionLow;
    pState->LastPrice = sc.Close[lastIdx];
    pState->ValueFormat = sc.BaseGraphValueFormat;
    pState->HasData = true;
}
