Deploying MLOps-enabled software for a solar power plant
Problem: Forecasting solar power plant output based on open-source weather data and historical power output.
Requirements: A local website to run the model and an MLOps pipeline to continuously update the model over time.

This involves a "continuous learning" approach: saving a trained model, retrieving it to train further when new data arrives, and replacing the old model if the new one performs better.

Current work is limited to the research phase—a linear workflow covering data reading (local files), processing, training, evaluation, and local model storage.

Additionally, there is a raw dataset provided by the plant (from which specific power output data is extracted) and a third-party dataset (Solcast) for weather data. These are merged along the time axis to create the model's input data.

@SolarPower contains the documentation and current research, while the model itself is located at @solarpower; use `extra_trees_oracle_weather.joblib` for the demo.

Data and model versioning management is required, along with a dashboard (in Vietnamese) featuring:
- Data display with date range filtering.
- Forecasts for 24-hour, 48-hour, etc., periods (details to be handled by Hương).
- Status reports (by date range) and forecast reports (based on predefined targets).
- Forecast accuracy reports (by date range).
- Data ingestion via Excel import or API calls.