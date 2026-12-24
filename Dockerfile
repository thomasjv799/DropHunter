FROM python:3.11-slim

WORKDIR /app

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt && useradd --create-home app

COPY . .
USER app

CMD ["python", "main.py"]
