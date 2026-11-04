export function createLearningController(service) {
  return {
    listQuestions: async (request, response) => {
      response.json(await service.listQuestions(request.validatedQuery))
    },

    getQuestion: async (request, response) => {
      const { questionId } = request.validatedParams
      const question = await service.getQuestion(questionId, request.validatedQuery.locale)
      if (!question) {
        response.status(404).json({ error: 'Published question not found.' })
        return
      }
      response.json({ question })
    },

    revealAnswer: async (request, response) => {
      const result = await service.revealAnswer(
        request.validatedParams.questionId,
        request.validatedBody.choice,
        request.validatedBody.locale,
      )
      if (!result) {
        response.status(404).json({ error: 'Published question not found.' })
        return
      }
      response.json({ answer: result })
    },

    listAdminQuestions: async (request, response) => {
      response.json(await service.listAdminQuestions(request.validatedQuery))
    },

    saveQuestion: async (request, response) => {
      const questionId = await service.saveQuestion({
        ...request.validatedBody,
        ...(request.validatedParams?.questionId
          ? { question_id: request.validatedParams.questionId }
          : {}),
      }, request.auth.user.id)
      response.status(request.method === 'POST' ? 201 : 200).json({ question_id: questionId })
    },

    archiveQuestion: async (request, response) => {
      const archived = await service.archiveQuestion(
        request.validatedParams.questionId,
        request.auth.user.id,
      )
      if (!archived) {
        response.status(404).json({ error: 'Question not found.' })
        return
      }
      response.status(204).end()
    },
  }
}
