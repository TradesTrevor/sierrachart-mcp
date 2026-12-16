#include "sierrachart.h"

#include <cctype>
#include <cstdint>
#include <cstring>
#include <string>

SCDLLName("Bench13_HttpBadge")

namespace
{
    bool ParseKeyValueLine(const char* responseChars, const char* targetKey, std::string& outValue)
    {
        if (responseChars == nullptr || targetKey == nullptr || targetKey[0] == '\0')
            return false;

        const std::string keyPrefix(targetKey);
        const char* p = responseChars;

        while (*p != '\0')
        {
            const char* lineStart = p;
            while (*p != '\0' && *p != '\n' && *p != '\r')
                ++p;

            std::string line(lineStart, static_cast<size_t>(p - lineStart));

            while (*p == '\r' || *p == '\n')
                ++p;

            // Trim leading spaces/tabs
            size_t first = 0;
            while (first < line.size() && (line[first] == ' ' || line[first] == '\t'))
                ++first;

            // Trim trailing spaces/tabs
            size_t last = line.size();
            while (last > first && (line[last - 1] == ' ' || line[last - 1] == '\t'))
                --last;

            if (last <= first)
                continue;

            const std::string trimmed = line.substr(first, last - first);
            const size_t eqPos = trimmed.find('=');
            if (eqPos == std::string::npos)
                continue;

            std::string k = trimmed.substr(0, eqPos);
            while (!k.empty() && (k.back() == ' ' || k.back() == '\t'))
                k.pop_back();

            if (k != keyPrefix)
                continue;

            std::string v = trimmed.substr(eqPos + 1);
            size_t vStart = 0;
            while (vStart < v.size() && (v[vStart] == ' ' || v[vStart] == '\t'))
                ++vStart;

            std::string cleanValue;
            for (size_t idx = vStart; idx < v.size(); ++idx)
            {
                const unsigned char ch = static_cast<unsigned char>(v[idx]);
                if (ch >= 32 && ch <= 126)
                    cleanValue.push_back(static_cast<char>(ch));
            }

            if (!cleanValue.empty())
            {
                outValue = cleanValue;
                return true;
            }
        }

        return false;
    }
}

SCSFExport scsf_Bench13HttpBadge(SCStudyInterfaceRef sc)
{
    SCInputRef Input_URL             = sc.Input[0];
    SCInputRef Input_PollIntervalSec = sc.Input[1];
    SCInputRef Input_HorizPos        = sc.Input[2];
    SCInputRef Input_VertPos         = sc.Input[3];

    if (sc.SetDefaults)
    {
        sc.GraphName = "Non-Blocking Async HTTP Regime Badge";
        sc.StudyDescription = "Polls a configurable URL asynchronously every N seconds, parses REGIME=<value>, and renders a pure-ASCII on-chart badge.";
        sc.GraphRegion = 0;
        sc.AutoLoop = 0;
        sc.UpdateAlways = 1;

        Input_URL.Name = "Regime Endpoint URL";
        Input_URL.SetString("http://127.0.0.1:8080/regime.txt");

        Input_PollIntervalSec.Name = "Poll Interval (Seconds)";
        Input_PollIntervalSec.SetInt(60);
        Input_PollIntervalSec.SetIntLimits(5, 3600);

        Input_HorizPos.Name = "Badge Horizontal Position (1-150)";
        Input_HorizPos.SetInt(5);
        Input_HorizPos.SetIntLimits(1, 150);

        Input_VertPos.Name = "Badge Vertical Position (1-100)";
        Input_VertPos.SetInt(92);
        Input_VertPos.SetIntLimits(1, 100);

        return;
    }

    int& r_RequestState          = sc.GetPersistentInt(1);
    int& r_Initialized           = sc.GetPersistentInt(2);
    int& r_DrawingLineNumber     = sc.GetPersistentInt(3);
    SCDateTime& r_LastRequestDT  = sc.GetPersistentSCDateTime(1);
    SCDateTime& r_LastSuccessDT  = sc.GetPersistentSCDateTime(2);
    SCString& r_RegimeValue      = sc.GetPersistentSCString(1);
    SCString& r_StatusText       = sc.GetPersistentSCString(2);

    if (sc.LastCallToFunction)
    {
        if (r_DrawingLineNumber != 0)
        {
            sc.DeleteACSChartDrawing(sc.ChartNumber, TOOL_DELETE_CHARTDRAWING, r_DrawingLineNumber);
            r_DrawingLineNumber = 0;
        }
        return;
    }

    if (r_Initialized == 0 || sc.IsFullRecalculation)
    {
        if (r_RequestState != HTTP_REQUEST_MADE)
        {
            r_RequestState = HTTP_REQUEST_NOT_SENT;
        }
        if (r_RegimeValue.IsEmpty())
            r_RegimeValue = "UNKNOWN";
        if (r_StatusText.IsEmpty())
            r_StatusText = "INIT";
        if (sc.IsFullRecalculation)
            r_DrawingLineNumber = 0;
        r_Initialized = 1;
    }

    const SCDateTime nowDT = sc.CurrentSystemDateTime;
    const int pollIntervalSec = Input_PollIntervalSec.GetInt();

    // 1. Handle completed asynchronous HTTP response when one arrives.
    if (r_RequestState == HTTP_REQUEST_MADE && sc.HTTPRequestID != 0)
    {
        if (sc.HTTPResponse.IsEmpty() || sc.HTTPResponse == ACSIL_HTTP_EMPTY_RESPONSE_TEXT)
        {
            r_RequestState = HTTP_REQUEST_ERROR;
            r_StatusText = "EMPTY";
        }
        else if (sc.HTTPResponse == ACSIL_HTTP_REQUEST_ERROR_TEXT)
        {
            r_RequestState = HTTP_REQUEST_ERROR;
            r_StatusText = "HTTP_ERR";
        }
        else
        {
            r_RequestState = HTTP_REQUEST_RECEIVED;
            std::string parsedRegime;
            if (ParseKeyValueLine(sc.HTTPResponse.GetChars(), "REGIME", parsedRegime))
            {
                r_RegimeValue = parsedRegime.c_str();
                r_StatusText = "OK";
                r_LastSuccessDT = nowDT;
            }
            else
            {
                r_StatusText = "NO_REGIME_KEY";
            }
        }
    }

    // 2. Trigger next non-blocking request only when no request is in flight and interval elapsed.
    const SCString url = Input_URL.GetString();
    const bool intervalElapsed = r_LastRequestDT.IsUnset()
        || (nowDT - r_LastRequestDT) >= SCDateTime::SECONDS(pollIntervalSec);

    if (r_RequestState != HTTP_REQUEST_MADE && intervalElapsed)
    {
        if (url.IsEmpty())
        {
            r_StatusText = "NO_URL";
        }
        else
        {
            r_LastRequestDT = nowDT;
            if (sc.MakeHTTPRequest(url))
            {
                r_RequestState = HTTP_REQUEST_MADE;
            }
            else
            {
                r_RequestState = HTTP_REQUEST_ERROR;
                r_StatusText = "REQ_FAIL";
            }
        }
    }

    // 3. Render pure-ASCII badge using s_UseTool.
    if (sc.HideStudy)
    {
        if (r_DrawingLineNumber != 0)
        {
            sc.DeleteACSChartDrawing(sc.ChartNumber, TOOL_DELETE_CHARTDRAWING, r_DrawingLineNumber);
            r_DrawingLineNumber = 0;
        }
        return;
    }

    if (r_DrawingLineNumber != 0 && sc.ChartDrawingExists(sc.ChartNumber, r_DrawingLineNumber) == 0)
    {
        r_DrawingLineNumber = 0;
    }

    SCString badgeText;
    if (!r_LastSuccessDT.IsUnset())
    {
        std::int64_t ageSeconds = (nowDT.ToUNIXTimeInMilliseconds() - r_LastSuccessDT.ToUNIXTimeInMilliseconds()) / 1000;
        if (ageSeconds < 0)
            ageSeconds = 0;

        badgeText.Format("REGIME: %s | AGE: %llds | %s",
            r_RegimeValue.GetChars(),
            static_cast<long long>(ageSeconds),
            (r_RequestState == HTTP_REQUEST_MADE) ? "POLLING" : r_StatusText.GetChars());
    }
    else
    {
        badgeText.Format("REGIME: %s | AGE: N/A | %s",
            r_RegimeValue.GetChars(),
            (r_RequestState == HTTP_REQUEST_MADE) ? "POLLING" : r_StatusText.GetChars());
    }

    s_UseTool Tool;
    Tool.Clear();
    Tool.ChartNumber = sc.ChartNumber;
    Tool.DrawingType = DRAWING_TEXT;
    Tool.Region = sc.GraphRegion;
    Tool.AddMethod = UTAM_ADD_OR_ADJUST;
    Tool.UseRelativeVerticalValues = 1;
    Tool.BeginDateTime = SCDateTime(Input_HorizPos.GetInt(), 0);
    Tool.BeginValue = static_cast<float>(Input_VertPos.GetInt());
    Tool.Color = (r_StatusText == "OK") ? RGB(100, 235, 140) : RGB(240, 190, 90);
    Tool.FontBackColor = RGB(22, 26, 32);
    Tool.TransparentLabelBackground = 0;
    Tool.FontFace = "Consolas";
    Tool.FontSize = 10;
    Tool.FontBold = 1;
    Tool.Text = badgeText;

    if (r_DrawingLineNumber != 0)
        Tool.LineNumber = r_DrawingLineNumber;

    if (sc.UseTool(Tool) > 0)
        r_DrawingLineNumber = Tool.LineNumber;
}
