#include "sierrachart.h"
#include <cctype>
#include <cmath>
#include <string>

SCDLLName("Bench13_HttpBadge")

namespace
{
    std::string TrimAscii(const std::string& input)
    {
        size_t start = 0;
        while (start < input.size() && std::isspace(static_cast<unsigned char>(input[start])))
            ++start;

        size_t end = input.size();
        while (end > start && std::isspace(static_cast<unsigned char>(input[end - 1])))
            --end;

        return input.substr(start, end - start);
    }

    std::string SanitizeAscii(const std::string& input)
    {
        std::string out;
        out.reserve(input.size());
        for (size_t i = 0; i < input.size(); ++i)
        {
            const unsigned char ch = static_cast<unsigned char>(input[i]);
            if (ch >= 32 && ch <= 126)
                out.push_back(static_cast<char>(ch));
        }
        return out;
    }

    bool ParseRegimeFromResponse(const char* rawResponse, std::string& outRegime)
    {
        if (rawResponse == nullptr || rawResponse[0] == '\0')
            return false;

        const std::string body(rawResponse);
        size_t pos = 0;

        while (pos < body.size())
        {
            size_t lineEnd = body.find_first_of("\r\n", pos);
            if (lineEnd == std::string::npos)
                lineEnd = body.size();

            std::string line = TrimAscii(body.substr(pos, lineEnd - pos));
            pos = lineEnd + 1;

            if (line.empty())
                continue;

            const size_t eqPos = line.find('=');
            if (eqPos == std::string::npos)
                continue;

            std::string key = TrimAscii(line.substr(0, eqPos));
            for (size_t k = 0; k < key.size(); ++k)
                key[k] = static_cast<char>(std::toupper(static_cast<unsigned char>(key[k])));

            if (key == "REGIME")
            {
                std::string value = SanitizeAscii(TrimAscii(line.substr(eqPos + 1)));
                if (!value.empty())
                {
                    outRegime = value;
                    return true;
                }
            }
        }

        return false;
    }
}

SCSFExport scsf_Bench13HttpBadge(SCStudyInterfaceRef sc)
{
    SCInputRef Input_Url             = sc.Input[0];
    SCInputRef Input_PollIntervalSec = sc.Input[1];
    SCInputRef Input_TimeoutSec      = sc.Input[2];

    if (sc.SetDefaults)
    {
        sc.GraphName = "Non-Blocking Async HTTP Regime Badge";
        sc.StudyDescription = "Polls a configurable URL every 60 seconds using Sierra Chart async HTTP requests, parses REGIME=<value>, and renders a pure-ASCII on-chart badge.";
        sc.AutoLoop = 0;
        sc.GraphRegion = 0;
        sc.UpdateAlways = 1;

        Input_Url.Name = "Regime Endpoint URL";
        Input_Url.SetString("http://127.0.0.1:8080/regime");

        Input_PollIntervalSec.Name = "Poll Interval (Seconds)";
        Input_PollIntervalSec.SetInt(60);
        Input_PollIntervalSec.SetIntLimits(5, 3600);

        Input_TimeoutSec.Name = "Request Timeout (Seconds)";
        Input_TimeoutSec.SetInt(20);
        Input_TimeoutSec.SetIntLimits(5, 300);

        return;
    }

    enum RequestStateEnum
    {
        STATE_IDLE = 0,
        STATE_IN_FLIGHT = 1
    };

    int& requestState          = sc.GetPersistentInt(1);
    int& hasSuccess            = sc.GetPersistentInt(2);
    double& lastRequestDays    = sc.GetPersistentDouble(1);
    double& lastSuccessDays    = sc.GetPersistentDouble(2);
    SCString& latestRegime     = sc.GetPersistentSCString(1);
    SCString& latestStatus     = sc.GetPersistentSCString(2);

    const int kBadgeLineNumber = 130001;

    if (sc.LastCallToFunction)
    {
        requestState = STATE_IDLE;
        hasSuccess = 0;
        lastRequestDays = 0.0;
        lastSuccessDays = 0.0;
        latestRegime = "";
        latestStatus = "";
        return;
    }

    if (sc.ArraySize <= 0)
        return;

    const double nowDays = sc.CurrentSystemDateTime.GetAsDouble();
    const double pollIntervalSec = static_cast<double>(Input_PollIntervalSec.GetInt());
    const double timeoutSec = static_cast<double>(Input_TimeoutSec.GetInt());
    const SCString url = Input_Url.GetString();

    if (latestRegime.GetLength() == 0)
        latestRegime = "UNKNOWN";

    if (latestStatus.GetLength() == 0)
        latestStatus = "INIT";

    // Handle active in-flight async HTTP request.
    if (requestState == STATE_IN_FLIGHT)
    {
        if (sc.HTTPResponse.GetLength() > 0)
        {
            if (sc.HTTPResponse == "HTTP_REQUEST_ERROR")
            {
                latestStatus = "HTTP_ERROR";
            }
            else
            {
                std::string parsedRegime;
                if (ParseRegimeFromResponse(sc.HTTPResponse.GetChars(), parsedRegime))
                {
                    latestRegime = parsedRegime.c_str();
                    latestStatus = "OK";
                    hasSuccess = 1;
                    lastSuccessDays = nowDays;
                }
                else
                {
                    latestStatus = "PARSE_ERROR";
                }
            }
            requestState = STATE_IDLE;
        }
        else
        {
            const double inFlightSec = (nowDays - lastRequestDays) * 86400.0;
            if (inFlightSec >= timeoutSec)
            {
                latestStatus = "TIMEOUT";
                requestState = STATE_IDLE;
            }
        }
    }

    // Start a new async HTTP request when idle and the poll interval has elapsed.
    if (requestState == STATE_IDLE && !sc.IsFullRecalculation && !sc.DownloadingHistoricalData)
    {
        const double elapsedSinceReqSec = (lastRequestDays > 0.0)
            ? ((nowDays - lastRequestDays) * 86400.0)
            : (pollIntervalSec + 1.0);

        if (elapsedSinceReqSec >= pollIntervalSec)
        {
            if (url.GetLength() == 0)
            {
                latestStatus = "NO_URL";
                lastRequestDays = nowDays;
            }
            else if (sc.MakeHTTPRequest(url))
            {
                requestState = STATE_IN_FLIGHT;
                lastRequestDays = nowDays;
            }
            else
            {
                latestStatus = "REQ_FAILED";
                lastRequestDays = nowDays;
            }
        }
    }

    SCString badgeText;
    if (hasSuccess)
    {
        int ageSec = static_cast<int>(std::floor((nowDays - lastSuccessDays) * 86400.0 + 0.5));
        if (ageSec < 0)
            ageSec = 0;

        badgeText.Format(
            "REGIME: %s | Age: %ds | Status: %s",
            latestRegime.GetChars(),
            ageSec,
            (requestState == STATE_IN_FLIGHT) ? "POLLING" : latestStatus.GetChars()
        );
    }
    else
    {
        badgeText.Format(
            "REGIME: %s | Age: N/A | Status: %s",
            latestRegime.GetChars(),
            (requestState == STATE_IN_FLIGHT) ? "POLLING" : latestStatus.GetChars()
        );
    }

    s_UseTool Tool;
    Tool.Clear();
    Tool.ChartNumber = sc.ChartNumber;
    Tool.DrawingType = DRAWING_TEXT;
    Tool.LineNumber = kBadgeLineNumber;
    Tool.AddMethod = UTAM_ADD_OR_ADJUST;
    Tool.Region = sc.GraphRegion;
    Tool.UseRelativeVerticalValues = 1;
    Tool.BeginIndex = sc.ArraySize - 1;
    Tool.BeginValue = 92.0f;
    Tool.Color = (latestStatus == "OK") ? RGB(100, 235, 140) : RGB(240, 200, 90);
    Tool.FontBackColor = RGB(18, 22, 28);
    Tool.TransparentLabelBackground = 0;
    Tool.FontSize = 10;
    Tool.FontBold = 1;
    Tool.TextAlignment = DT_RIGHT | DT_TOP;
    Tool.Text = badgeText;
    sc.UseTool(Tool);
}
