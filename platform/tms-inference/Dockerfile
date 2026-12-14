FROM python:3.11-slim
WORKDIR /app
COPY tms-inference/requirements.txt ./requirements.txt
RUN pip install --no-cache-dir -r requirements.txt
COPY tms-inference/ ./
# Code lineage: the git commit this image was built from. Every model the trainer
# fits in this image records it in model_versions.code_commit (training.code_commit()).
# Declared after the pip layer so a new commit does not reinstall dependencies.
ARG GIT_SHA=unknown
ENV TMS_BUILD_COMMIT=$GIT_SHA
LABEL org.opencontainers.image.revision=$GIT_SHA
EXPOSE 8100
CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8100"]
