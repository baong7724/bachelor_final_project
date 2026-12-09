FROM python:3.11-slim
WORKDIR /app
COPY tms-inference/requirements.txt ./requirements.txt
RUN pip install --no-cache-dir -r requirements.txt
COPY tms-inference/ ./
EXPOSE 8100
CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8100"]
