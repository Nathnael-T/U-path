export function paginationWindow({ page, limit }) {
  return {
    skip: (page - 1) * limit,
    take: limit,
  }
}

export function paginatedResponse(data, total, { page, limit }) {
  return {
    data,
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
    },
  }
}
