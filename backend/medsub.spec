# -*- mode: python ; coding: utf-8 -*-
"""
PyInstaller spec for MedSub Studio desktop app.
Build:   pyinstaller medsub.spec --distpath ../dist --workpath ../build --noconfirm
Output:  dist/MedSub/MedSub.exe
"""

from pathlib import Path
from PyInstaller.utils.hooks import collect_dynamic_libs

block_cipher = None

BACKEND_DIR   = Path(SPECPATH)
FRONTEND_DIST = BACKEND_DIR.parent / "frontend" / "dist"
ASSETS_DIR    = BACKEND_DIR / "assets"
APP_PKG_DIR   = BACKEND_DIR / "app"
VENV_PKGS     = BACKEND_DIR / ".venv" / "Lib" / "site-packages"
FFMPEG_BIN    = next((VENV_PKGS / "imageio_ffmpeg" / "binaries").glob("ffmpeg*.exe"))
WEBVIEW_HOOK  = str(VENV_PKGS / "webview" / "__pyinstaller")

hidden = [
    # Explicit app packages
    "app",
    "app.main",
    "app.config",
    "app.models",
    "app.routers",
    "app.routers.media",
    "app.services",
    "app.services.ai_director",
    "app.services.ai_matte_service",
    "app.services.audio_transcriber",
    "app.services.background_engine",
    "app.services.broll_fetcher",
    "app.services.cache_service",
    "app.services.camera_rig",
    "app.services.card_compositor",
    "app.services.cut_service",
    "app.services.font_manager",
    "app.services.frame_renderer",
    "app.services.kit_math",
    "app.services.matting_engine",
    "app.services.motion_graphics",
    "app.services.normalized_layout",
    "app.services.rtl_layout",
    "app.services.scene_matcher",
    "app.services.sfx_mixer",
    "app.services.srt_parser",
    "app.services.video_pipeline",
    "app.utils",
    "app.utils.color_utils",
    # ONNX Runtime DirectML (Windows desktop default; no PyTorch)
    "onnxruntime",
    "onnxruntime.capi",
    "onnxruntime.capi._pybind_state",
    # FastAPI / Uvicorn
    "uvicorn",
    "uvicorn.logging",
    "uvicorn.loops", "uvicorn.loops.auto", "uvicorn.loops.asyncio",
    "uvicorn.protocols", "uvicorn.protocols.http", "uvicorn.protocols.http.auto",
    "uvicorn.protocols.http.h11_impl", "uvicorn.protocols.http.httptools_impl",
    "uvicorn.protocols.websockets", "uvicorn.protocols.websockets.auto",
    "uvicorn.protocols.websockets.websockets_impl",
    "uvicorn.protocols.websockets.wsproto_impl",
    "uvicorn.lifespan", "uvicorn.lifespan.off", "uvicorn.lifespan.on",
    "fastapi", "fastapi.routing",
    "starlette", "starlette.routing", "starlette.staticfiles", "starlette.responses",
    "starlette.middleware.cors",
    # Pydantic
    "pydantic", "pydantic_core",
    # Arabic / BiDi
    "arabic_reshaper", "bidi", "bidi.algorithm",
    # Imaging & processing
    "PIL", "PIL._imagingtk", "PIL.Image", "PIL.ImageFont", "PIL.ImageDraw", "PIL.ImageFilter",
    "numpy", "numpy.core._multiarray_umath",
    "cv2",
    "fontTools", "fontTools.ttLib",
    # Webview / WinForms
    "webview", "webview.platforms.winforms", "webview.platforms.edgechromium",
    # HTTP
    "httpx", "anyio", "anyio._backends._asyncio", "sniffio",
    "multipart", "python_multipart",
]

datas = [
    (str(FRONTEND_DIST), "frontend/dist"),
    (str(FFMPEG_BIN),    "imageio_ffmpeg/binaries"),
]
# Bundle assets subdirectories except assets/models (shipped via electron-builder extraResources).
for _asset_entry in ASSETS_DIR.iterdir():
    if _asset_entry.name == "models":
        continue
    datas.append((str(_asset_entry), f"assets/{_asset_entry.name}" if _asset_entry.is_dir() else "assets"))

onnxruntime_binaries = collect_dynamic_libs("onnxruntime")

a = Analysis(
    [str(BACKEND_DIR / "server.py")],
    pathex=[str(BACKEND_DIR)],
    binaries=onnxruntime_binaries,
    datas=datas,
    hiddenimports=hidden,
    hookspath=[WEBVIEW_HOOK],
    hooksconfig={},
    runtime_hooks=[],
    excludes=["tkinter", "matplotlib", "pandas", "IPython", "pytest", "torch", "torchaudio", "torchvision", "caffe2"],
    win_no_prefer_redirects=False,
    win_private_assemblies=False,
    cipher=block_cipher,
    noarchive=False,
)

pyz = PYZ(a.pure, a.zipped_data, cipher=block_cipher)

exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name="MedSub",
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=True,
    console=False,
    disable_windowed_traceback=False,
    target_arch=None,
    codesign_identity=None,
    entitlements_file=None,
)

coll = COLLECT(
    exe,
    a.binaries,
    a.zipfiles,
    a.datas,
    strip=False,
    upx=True,
    upx_exclude=[],
    name="MedSub",
)
