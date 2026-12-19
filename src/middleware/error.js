/**
 * Catch-all for unmatched routes. Returns JSON so clients (React Query)
 * get a consistent shape.
 */
export function notFound(req, res) {
    res.status(404).json({
        error: "Route not found",
        path: req.originalUrl,
        method: req.method,
    });
}

/**
 * Global error handler. Express requires the 4-arg signature.
 */
export function errorHandler(err, req, res, _next) {
    const status = err.status || err.statusCode || 500;
    if (status >= 500) {
        console.error("Server error:", err);
    }
    res.status(status).json({
        error: err.message || "Internal server error",
    });
}
