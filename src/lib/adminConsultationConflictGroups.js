function groupAdminConsultationConflicts(conflicts) {
  return conflicts.reduce((groups, conflict) => {
    if (conflict.session?.operational_state === 'operational') groups.operational.push(conflict)
    else groups.history.push(conflict)
    return groups
  }, { operational: [], history: [] })
}

export { groupAdminConsultationConflicts }
