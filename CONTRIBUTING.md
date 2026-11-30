# Contributing to MedSub Studio

Thank you for your interest in contributing to **MedSub Studio**!

## Development Setup

1. **Backend (Python 3.12+)**
   ```bash
   cd backend
   python -m venv .venv
   # Windows: .venv\Scripts\Activate.ps1
   # macOS/Linux: source .venv/bin/activate
   pip install -r requirements.txt
   cp .env.example .env
   uvicorn app.main:app --host 127.0.0.1 --port 8000 --reload
   ```

2. **Frontend (Node.js 20+)**
   ```bash
   cd frontend
   npm ci
   npm run dev
   ```

## Quality Checks Before Opening a Pull Request

- **Frontend**
  ```bash
  cd frontend
  npx tsc --noEmit
  npx vitest run
  npm run build
  ```
- **Backend & Shared Layout Parity**
  ```bash
  python -m unittest shared/tests/test_golden_layout.py -v
  cd backend
  python -m unittest discover -s tests -p "test_*.py" -v
  python verify_merged_pipeline.py
  ```

## Guidelines

- Keep `frontend/src/utils/normalizedLayout.ts` and `backend/app/services/normalized_layout.py` mathematically aligned with `shared/specs/layout_spec_v1.json` and `shared/test_vectors/layout_golden_vectors.json`.
- Use integer sequence frames (`startFrame`, `endFrame`) and `SequenceConfig.fps` rather than per-clip frame rates.
- Never commit API keys, `.env` files, rendered `.mp4`/`.mov` outputs, build artifacts, or proprietary font binaries.
- Ensure all temporary files created by tests are cleaned up in `tearDown()` / `finally` blocks.
