/** Response envelope helpers — docs/03-API_AND_ACCESS_CONTROL.md §3. */
export function ok(response, data, message) {
  response.status(200).json({ success: true, ...(message ? { message } : {}), data });
}

export function created(response, data, message = 'Created') {
  response.status(201).json({ success: true, message, data });
}

export function paginated(response, { rows, count }, { page, pageSize }) {
  response.status(200).json({
    success: true,
    data: rows,
    meta: { page, pageSize, total: count, totalPages: Math.max(1, Math.ceil(count / pageSize)) },
  });
}

/** Wraps an async controller so rejected promises reach the error handler. */
export const handle = (controller) => (request, response, next) => {
  Promise.resolve(controller(request, response, next)).catch(next);
};
