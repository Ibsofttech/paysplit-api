import express from "express";
import { z } from "zod"
import swaggerUi from "swagger-ui-express"
import { registry, generateOpenApiDocument } from "./docs/openapi.js";


const app = express()

registry.registerPath({
    method: "get",
    path: "/health",
    tags: ["system"],
    summary: "check that the API is running",
    responses: {
        200: {
            description: "API is up",
            "content": {
                "application/json": {
                    schema: z.object({status: z.string() })
                }
            }
        }
    }
})


app.get("/health", (req, res) => {
    res.json({ status: "healthy"})
});

const openApiDoc = generateOpenApiDocument();

app.get("/openapi.json", (req, res) => {
  res.json(openApiDoc);
});

app.use("/docs", swaggerUi.serve, swaggerUi.setup(openApiDoc));

export default app