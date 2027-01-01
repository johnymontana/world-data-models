# Validation of the degree days

| File | What it is |
| --- | --- |
| `make_golden.py` | Runs xclim and writes `golden/` and `made/` |
| `requirements.txt` | The exact package versions the committed files were made with |
| `golden/xclim.json` | Yearly heating and cooling degree days from [xclim](https://github.com/Ouranosinc/xclim) 1.0.2 (Apache-2.0), for three series and five bases |
| `recorded/` | Answers of the Open-Meteo climate API, byte for byte; see below |
| `made/four-years.json` | A made-up series in the same form. Not climate data |
| `validation.json` | The record of every comparison, its tolerance and its test, with the hash of each file in `golden/`, `recorded/` and `made/`; `node validation/check.mjs` checks it ([format](../README.md)) |

The app's unit tests (`npm test` in `app/`) read both through the app's own reader and compare
with an absolute tolerance of **1e-8 °C days**: both sides add the same differences, so
only rounding in sums of up to 366 doubles may separate them. Library, version and
tolerance were fixed before the first comparison. xclim gives no value for a year with a
missing day, and the tests require the same. The largest difference is 2.5e-11 °C days
(70 yearly values, Node 22 on x86-64 Linux).

To rebuild, or to check that the committed files are what the script makes (Python 3.13, from the repository root):

```sh
python3.13 -m venv .venv-degree-days
.venv-degree-days/bin/pip install -r validation/degree-days/requirements.txt
.venv-degree-days/bin/python validation/degree-days/make_golden.py --check
```

## The recorded answers

Fetched with curl on 2027-01-01 from
`https://climate-api.open-meteo.com/v1/climate`, all with `longitude=-0.1` unless noted and
`daily=temperature_2m_mean`. The Charleston request ran at 21:00 UTC and the other four
between 09:46 and 09:48 UTC.

| File | Asked for | HTTP | SHA-256 |
| --- | --- | --- | --- |
| `charleston-1995-2049.json` | latitude 32.79, longitude −79.99, 1995-01-01 through 2049-12-31, `MRI_AGCM3_2_S,HiRAM_SIT_HR,FGOALS_f3_H,EC_Earth3P_HR` | 200 | `8054de9ec271bca69df95fad16e21739ef36cbed0f70a3393fd16c92747cb481` |
| `london-2040.json` | latitude 51.5, 2040, `MRI_AGCM3_2_S` | 200 | `888e698cb6fe2758ccd75ac0364cf250bbc2f85696ae8e4dd3e3de925262739e` |
| `london-two-models.json` | latitude 51.5, 1 to 3 January 2040, `MRI_AGCM3_2_S,CMCC_CM2_VHR4` | 200 | `47ece71a8b7c73837bf884abc943648eea7537a27c51d5440f4b65e040f7a8c9` |
| `rate-limit-429.json` | latitude 51.5, 2040, seven models | 429 | `acb92391e285420a55507ea9b4ea61bb2beb2c6976c4e0938e5c90efaa188a27` |
| `out-of-range-400.json` | latitude 99, longitude 0, 2040, `MRI_AGCM3_2_S` | 400 | `a2f020e4544f4d89031006e052333801da4e5ae32f331d57f97cd4312ce5d185` |

The reader test compares every day of the four Charleston series with the recording.
The browser check `degree-days-recorded` replays it and sums differences from 18 °C in
integer tenths. It checks all 42 numbers in the summary and 440 in the two chart tables
with the same rounding allowance as the synthetic cases.

The temperatures are CMIP6 model output provided by [Open-Meteo](https://open-meteo.com/),
CC BY 4.0. The free service they came from is for non-commercial use only.
