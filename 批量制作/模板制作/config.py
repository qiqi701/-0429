import os
from pathlib import Path


DEFAULT_BASE_DIR = Path(__file__).resolve().parent
BASE_DIR = Path(os.environ.get("NOVEL_VIDEO_BASE_DIR", str(DEFAULT_BASE_DIR))).resolve()

NOVEL_DIR = BASE_DIR / "素材库/小说库"
PROCESSED_DIR = BASE_DIR / "素材库/已处理"
REJECTED_DIR = PROCESSED_DIR / "不合格"
BG_DIR = BASE_DIR / "素材库/背景图片"
BGM_DIR = BASE_DIR / "素材库/背景音乐"
OUTPUT_DIR = BASE_DIR / "输出"
TOP_LAYER_DIR = BASE_DIR / "素材库/顶层图库"
END_FRAME_DIR = BASE_DIR / "素材库/尾帧视频库"
OVERLAY_IMAGE = TOP_LAYER_DIR / "顶层图.png"
ENDING_VIDEO = END_FRAME_DIR / "结尾.mp4"

FONT_PATH = Path("/System/Library/Fonts/Hiragino Sans GB.ttc")

FFMPEG_MAX_RETRIES = 3
FFMPEG_RETRY_DELAY = 2
# 每本参与成片 / 预处理的**源分节**上限；过小会导致「后文/第二章」永远进不了 batch。可用环境变量覆盖。
CHAPTER_LIMIT_PER_NOVEL = int(os.environ.get("NOVEL_CHAPTER_LIMIT_PER_NOVEL", "50"))
TRAILING_BLANK_LINES = 0
# 前 2 章等短篇成片常见 40～50s；原 45s 会误杀约 44s 的合格任务。用环境变量可改回 45/60 等更严值。
MIN_VIDEO_DURATION_SEC = int(os.environ.get("NOVEL_VIDEO_MIN_DURATION_SEC", "40"))
MAX_VIDEO_DURATION_SEC = 300

FONT_SIZE = 30
LINE_SPACING = 10
TEXT_TOP = 120
TEXT_BOTTOM = 1140
SPEED = 70
DELAY_SEC = 2
END_HOLD_SEC = 1
TEXT_LEFT = 120
X_OFFSET = -50
OUTPUT_WIDTH = 720
ROLLING_WIDTH = 670

TEXT_IMAGE_BG = (0, 0, 0, 0)
TEXT_FILL = (0, 0, 0, 255)
SHADOW_FILL = (255, 255, 255, 150)
SHADOW_OFFSET = (2, 2)
# auto_fit_px 折行：`max(1, ROLLING_WIDTH - SHADOW_OFFSET[0] - ROLLING_WRAP_SAFETY_PX)`；须与前端 `rollingTextWrap.ts` 一致
# Pillow textbbox often 偏小、抗锯齿会略溢出；成片条带 FFmpeg 裁剪很硬，留白宁大勿少
ROLLING_WRAP_SAFETY_PX = 14

# 历史常量；成片折行已由 batch_sop_v2.auto_fit_px 按 ROLLING_WIDTH + Pillow 测宽处理。
FIRST_LINE_CHARS = 20
MID_LINE_CHARS = 22
BAN_FIRST = """，、；。！？："'）】"""
INDENT_SPACES = "      "
