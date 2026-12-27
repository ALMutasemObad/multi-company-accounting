import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ApiError } from "../api";
import { useOnChange } from "../use-on-change";
import { useAuthorization } from "../authorization-context";
import { useI18n } from "../i18n";
import {
  createProjectRequestSender,
  type CommentList, type Customer, type DependencyList, type Detail, type Employee, type List,
  type Notice, type PhaseList, type Priority, type Project, type Role, type Status,
  type TaskAssignment, type TaskAssignmentList, type TaskList, type TaskOption,
} from "./general-projects-shared";

export function useGeneralProjectsData(notify: Notice) {
  const [api] = useState(() => createProjectRequestSender());
  const preserveDrafts = useRef(false);
  const [conflict, setConflict] = useState("");
  const { t, formatDateTime } = useI18n();
  const { permissionSet } = useAuthorization();
  const canManage = permissionSet.has("general_projects.manage");
  const canProgress = permissionSet.has("general_projects.progress");
  const canFollow = permissionSet.has("general_projects.follow");
  const canComment = permissionSet.has("general_projects.comment");
  const canReadCustomers = permissionSet.has("customers.view");
  const [projects, setProjects] = useState<Project[]>([]);
  const [meta, setMeta] = useState<List["meta"]>({ page: 1, pageSize: 10, total: 0, totalPages: 0 });
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<Status | "">("");
  const [scope, setScope] = useState<"ALL" | "MINE" | "FOLLOWING">("ALL");
  const [selectedId, setSelectedId] = useState("");
  const [detail, setDetail] = useState<Detail | null>(null);
  const detailRequestSequence = useRef(0);
  const [phases, setPhases] = useState<(PhaseList & { projectId: string }) | null>(null);
  const phaseRequestSequence = useRef(0);
  const [phasePage, setPhasePage] = useState(1);
  const [newPhaseTitle, setNewPhaseTitle] = useState("");
  const [selectedPhaseId, setSelectedPhaseId] = useState("");
  const [phaseDraft, setPhaseDraft] = useState({ title: "", description: "", plannedStartDate: "", targetEndDate: "" });
  const [tasks, setTasks] = useState<(TaskList & { projectId: string; phaseId: string }) | null>(null);
  const taskRequestSequence = useRef(0);
  const [taskPage, setTaskPage] = useState(1);
  const [newTaskTitle, setNewTaskTitle] = useState("");
  const [selectedTaskId, setSelectedTaskId] = useState("");
  const currentSelection = useRef("");
  const selection = JSON.stringify([selectedId, selectedPhaseId, selectedTaskId]);
  useLayoutEffect(() => { currentSelection.current = selection; }, [selection]);
  const [taskDraft, setTaskDraft] = useState({ title: "", description: "", priority: "NORMAL" as Priority,
    plannedStartDate: "", dueDate: "" });
  const [dependencies, setDependencies] = useState<(DependencyList & { projectId: string }) | null>(null);
  const dependencyRequestSequence = useRef(0);
  const [dependencyPage, setDependencyPage] = useState(1);
  const [taskOptions, setTaskOptions] = useState<TaskOption[]>([]);
  const [taskOptionSearch, setTaskOptionSearch] = useState("");
  const [predecessorTaskId, setPredecessorTaskId] = useState("");
  const [comments, setComments] = useState<(CommentList & { projectId: string }) | null>(null);
  const commentRequestSequence = useRef(0);
  const [commentPage, setCommentPage] = useState(1);
  const [commentBody, setCommentBody] = useState("");
  const [commentTargetTaskId, setCommentTargetTaskId] = useState("");
  const [taskAssignments, setTaskAssignments] = useState<(TaskAssignmentList & { projectId: string; taskId: string }) | null>(null);
  const assignmentRequestSequence = useRef(0);
  const [assignmentPage, setAssignmentPage] = useState(1);
  const [taskMemberId, setTaskMemberId] = useState("");
  const [taskMemberRole, setTaskMemberRole] = useState<TaskAssignment["role"]>("RESPONSIBLE");
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [customerSearch, setCustomerSearch] = useState("");
  const [employeeSearch, setEmployeeSearch] = useState("");
  const [pickedCustomers, setPickedCustomers] = useState<Customer[]>([]);
  const [pickedEmployees, setPickedEmployees] = useState<Employee[]>([]);
  const [newName, setNewName] = useState("");
  const [newCustomerId, setNewCustomerId] = useState("");
  const [newManagerId, setNewManagerId] = useState("");
  const [editName, setEditName] = useState("");
  const [editDescription, setEditDescription] = useState("");
  const [editCustomerId, setEditCustomerId] = useState("");
  const [memberId, setMemberId] = useState("");
  const [memberRole, setMemberRole] = useState<Role>("CONTRIBUTOR");
  const [reason, setReason] = useState("");
  const [loading, setLoading] = useState(true);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");

  useOnChange(selectedId, () => {
    setPhases(null); setPhasePage(1); setSelectedPhaseId(""); setTasks(null);
    setDependencies(null); setDependencyPage(1); setPredecessorTaskId(""); setTaskOptions([]);
    setComments(null); setCommentPage(1); setCommentBody(""); setCommentTargetTaskId("");
  });
  useOnChange(selectedPhaseId, () => { setTasks(null); setTaskPage(1); setSelectedTaskId(""); setTaskAssignments(null); });
  useOnChange(selectedTaskId, () => {
    setTaskAssignments(null); setAssignmentPage(1); setCommentTargetTaskId("");
    setDependencies(null); setDependencyPage(1); setPredecessorTaskId("");
  });
  useOnChange(selection, () => setConflict(""));

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const query = new URLSearchParams({ page: String(page), pageSize: "10", scope });
      if (search.trim()) query.set("search", search.trim());
      if (status) query.set("status", status);
      const result = await api<List>(`/general-projects?${query}`);
      setProjects(result.data); setMeta(result.meta);
      setSelectedId(current => result.data.some(project => project.id === current) ? current : result.data[0]?.id ?? "");
      setError("");
    } catch (cause) { setError(cause instanceof Error ? cause.message : t("generalProjects.loadingError")); }
    finally { setLoading(false); }
  }, [api, page, search, status, scope, t]);

  const loadDetail = useCallback(async () => {
    const sequence = ++detailRequestSequence.current;
    if (!selectedId) { setDetail(null); return; }
    try {
      const result = await api<Detail>(`/general-projects/${selectedId}`);
      if (sequence === detailRequestSequence.current) setDetail(result);
    }
    catch (cause) { notify(cause instanceof Error ? cause.message : t("generalProjects.loadingError"), "error"); }
  }, [api, selectedId, notify, t]);

  const loadPhases = useCallback(async () => {
    const sequence = ++phaseRequestSequence.current;
    if (!selectedId) { setPhases(null); return; }
    try {
      const result = await api<PhaseList>(`/general-projects/${selectedId}/phases?page=${phasePage}&pageSize=10`);
      if (sequence === phaseRequestSequence.current) setPhases({ ...result, projectId: selectedId });
    } catch (cause) {
      if (sequence === phaseRequestSequence.current) {
        setPhases(null); notify(cause instanceof Error ? cause.message : t("generalProjects.loadingError"), "error");
      }
    }
  }, [api, selectedId, phasePage, notify, t]);
  const loadTasks = useCallback(async () => {
    const sequence = ++taskRequestSequence.current;
    if (!selectedId || !selectedPhaseId) { setTasks(null); return; }
    try {
      const result = await api<TaskList>(`/general-projects/${selectedId}/phases/${selectedPhaseId}/tasks?page=${taskPage}&pageSize=10`);
      if (sequence === taskRequestSequence.current) setTasks({ ...result, projectId: selectedId, phaseId: selectedPhaseId });
    } catch (cause) {
      if (sequence === taskRequestSequence.current) {
        setTasks(null); notify(cause instanceof Error ? cause.message : t("generalProjects.loadingError"), "error");
      }
    }
  }, [api, selectedId, selectedPhaseId, taskPage, notify, t]);
  const loadTaskAssignments = useCallback(async () => {
    const sequence = ++assignmentRequestSequence.current;
    if (!selectedId || !selectedTaskId) { setTaskAssignments(null); return; }
    try {
      const result = await api<TaskAssignmentList>(`/general-projects/${selectedId}/tasks/${selectedTaskId}/assignments?page=${assignmentPage}&pageSize=10`);
      if (sequence === assignmentRequestSequence.current) setTaskAssignments({ ...result, projectId: selectedId, taskId: selectedTaskId });
    } catch (cause) {
      if (sequence === assignmentRequestSequence.current) {
        setTaskAssignments(null); notify(cause instanceof Error ? cause.message : t("generalProjects.loadingError"), "error");
      }
    }
  }, [api, selectedId, selectedTaskId, assignmentPage, notify, t]);
  const loadDependencies = useCallback(async () => {
    const sequence = ++dependencyRequestSequence.current;
    if (!selectedId) { setDependencies(null); return; }
    try {
      const query = new URLSearchParams({ page: String(dependencyPage), pageSize: "10" });
      if (selectedTaskId) query.set("taskId", selectedTaskId);
      const result = await api<DependencyList>(`/general-projects/${selectedId}/task-dependencies?${query}`);
      if (sequence === dependencyRequestSequence.current) setDependencies({ ...result, projectId: selectedId });
    } catch (cause) {
      if (sequence === dependencyRequestSequence.current) {
        setDependencies(null); notify(cause instanceof Error ? cause.message : t("generalProjects.loadingError"), "error");
      }
    }
  }, [api, selectedId, selectedTaskId, dependencyPage, notify, t]);
  const loadComments = useCallback(async () => {
    const sequence = ++commentRequestSequence.current;
    if (!selectedId) { setComments(null); return; }
    try {
      const result = await api<CommentList>(`/general-projects/${selectedId}/comments?page=${commentPage}&pageSize=10`);
      if (sequence === commentRequestSequence.current) setComments({ ...result, projectId: selectedId });
    } catch (cause) {
      if (sequence === commentRequestSequence.current) {
        setComments(null); notify(cause instanceof Error ? cause.message : t("generalProjects.loadingError"), "error");
      }
    }
  }, [api, selectedId, commentPage, notify, t]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => { void loadDetail(); }, [loadDetail]);
  useEffect(() => { preserveDrafts.current = false; }, [selection]);
  useEffect(() => { void loadPhases(); }, [loadPhases]);
  useEffect(() => {
    const phase = phases?.data.find(row => row.id === selectedPhaseId);
    if (phase && !preserveDrafts.current) setPhaseDraft({ title: phase.title, description: phase.description ?? "",
      plannedStartDate: phase.plannedStartDate ?? "", targetEndDate: phase.targetEndDate ?? "" });
  }, [selectedPhaseId, phases]);
  useEffect(() => { void loadTasks(); }, [loadTasks]);
  useEffect(() => {
    const task = tasks?.data.find(row => row.id === selectedTaskId);
    if (task && !preserveDrafts.current) setTaskDraft({ title: task.title, description: task.description ?? "", priority: task.priority,
      plannedStartDate: task.plannedStartDate ?? "", dueDate: task.dueDate ?? "" });
  }, [selectedTaskId, tasks]);
  useEffect(() => { void loadTaskAssignments(); }, [loadTaskAssignments]);
  useEffect(() => { void loadDependencies(); }, [loadDependencies]);
  useEffect(() => { void loadComments(); }, [loadComments]);
  useEffect(() => {
    if (!selectedId || !canManage) { setTaskOptions([]); return; }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      const query = taskOptionSearch.trim() ? `?search=${encodeURIComponent(taskOptionSearch.trim())}` : "";
      void api<{ data: TaskOption[] }>(`/general-projects/${selectedId}/task-options${query}`, { signal: controller.signal })
        .then(result => { if (!controller.signal.aborted) setTaskOptions(result.data); })
        .catch(cause => { if (!controller.signal.aborted) notify(cause instanceof Error ? cause.message : t("generalProjects.loadingError"), "error"); });
    }, 250);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [api, selectedId, canManage, taskOptionSearch, notify, t]);
  useEffect(() => {
    if (preserveDrafts.current) return;
    setEditName(detail?.project.nameAr ?? "");
    setEditDescription(detail?.project.description ?? "");
    setEditCustomerId(detail?.project.customer?.id ?? "");
  }, [detail?.project.id, detail?.project.version]);
  useEffect(() => {
    if (!canManage) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      const query = employeeSearch.trim() ? `?search=${encodeURIComponent(employeeSearch.trim())}` : "";
      void api<{ data: Employee[] }>(`/general-projects/employee-options${query}`, { signal: controller.signal })
        .then(result => { if (!controller.signal.aborted) setEmployees(result.data); })
        .catch(cause => { if (!controller.signal.aborted) notify(cause instanceof Error ? cause.message : t("generalProjects.loadingError"), "error"); });
    }, 250);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [api, canManage, employeeSearch, notify, t]);
  useEffect(() => {
    if (!canManage || !canReadCustomers) { setCustomers([]); return; }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      const query = customerSearch.trim() ? `?search=${encodeURIComponent(customerSearch.trim())}` : "";
      void api<{ data: Customer[] }>(`/general-projects/customer-options${query}`, { signal: controller.signal })
        .then(result => { if (!controller.signal.aborted) setCustomers(result.data); })
        .catch(cause => { if (!controller.signal.aborted) notify(cause instanceof Error ? cause.message : t("generalProjects.loadingError"), "error"); });
    }, 250);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [api, canManage, canReadCustomers, customerSearch, notify, t]);

  const employeeOptions = [...pickedEmployees, ...employees].filter((employee, index, all) => all.findIndex(candidate => candidate.id === employee.id) === index);
  const customerOptions = [...pickedCustomers, ...customers].filter((customer, index, all) => all.findIndex(candidate => candidate.id === customer.id) === index);
  const selectEmployee = (id: string, setter: (value: string) => void) => {
    setter(id);
    const employee = employeeOptions.find(option => option.id === id);
    if (employee) setPickedEmployees(current => current.some(option => option.id === id) ? current : [...current, employee]);
  };
  const selectCustomer = (id: string, setter: (value: string) => void) => {
    setter(id);
    const customer = customerOptions.find(option => option.id === id);
    if (customer) setPickedCustomers(current => current.some(option => option.id === id) ? current : [...current, customer]);
  };

  const refreshConflict = async () => {
    const requested = currentSelection.current;
    const sequence = ++detailRequestSequence.current;
    ++phaseRequestSequence.current; ++taskRequestSequence.current;
    ++assignmentRequestSequence.current; ++dependencyRequestSequence.current;
    setWorking(true);
    preserveDrafts.current = true;
    try {
      const [freshDetail, freshPhases, freshTasks, freshAssignments, freshDependencies] = await Promise.all([
        api<Detail>(`/general-projects/${selectedId}`),
        api<PhaseList>(`/general-projects/${selectedId}/phases?page=${phasePage}&pageSize=10`),
        selectedPhaseId ? api<TaskList>(`/general-projects/${selectedId}/phases/${selectedPhaseId}/tasks?page=${taskPage}&pageSize=10`) : null,
        selectedTaskId ? api<TaskAssignmentList>(`/general-projects/${selectedId}/tasks/${selectedTaskId}/assignments?page=${assignmentPage}&pageSize=10`) : null,
        api<DependencyList>(`/general-projects/${selectedId}/task-dependencies?page=${dependencyPage}&pageSize=10${selectedTaskId ? `&taskId=${selectedTaskId}` : ""}`),
      ]);
      if (requested !== currentSelection.current || sequence !== detailRequestSequence.current) return;
      setDetail(freshDetail);
      setPhases({ ...freshPhases, projectId: selectedId });
      if (freshTasks) setTasks({ ...freshTasks, projectId: selectedId, phaseId: selectedPhaseId });
      if (freshAssignments) setTaskAssignments({ ...freshAssignments, projectId: selectedId, taskId: selectedTaskId });
      setDependencies({ ...freshDependencies, projectId: selectedId });
      setConflict("");
    } catch (cause) { notify(cause instanceof Error ? cause.message : t("generalProjects.loadingError"), "error"); }
    finally { setWorking(false); }
  };
  const execute = async (work: () => Promise<unknown>, message: string) => {
    setWorking(true);
    try { await work(); preserveDrafts.current = false; setConflict(""); await load(); await loadDetail(); await loadPhases(); await loadTasks();
      await loadTaskAssignments(); await loadDependencies(); await loadComments(); notify(message); }
    catch (cause) {
      if (cause instanceof ApiError && cause.reason === "VERSION_CONFLICT") setConflict(cause.message);
      notify(cause instanceof Error ? cause.message : t("generalProjects.loadingError"), "error");
    }
    finally { setWorking(false); }
  };

  return {
    t, formatDateTime, canManage, canProgress, canFollow, canComment, canReadCustomers,
    conflict, refreshConflict, working, setWorking, api, execute, load,
    projects, meta, setPage, search, setSearch, status, setStatus, scope, setScope,
    selectedId, setSelectedId, detail,
    phases, setPhasePage, newPhaseTitle, setNewPhaseTitle, selectedPhaseId, setSelectedPhaseId,
    phaseDraft, setPhaseDraft,
    tasks, setTaskPage, newTaskTitle, setNewTaskTitle, selectedTaskId, setSelectedTaskId,
    taskDraft, setTaskDraft,
    dependencies, setDependencyPage, taskOptions, taskOptionSearch, setTaskOptionSearch,
    predecessorTaskId, setPredecessorTaskId,
    comments, setCommentPage, commentBody, setCommentBody, commentTargetTaskId, setCommentTargetTaskId,
    taskAssignments, setAssignmentPage, taskMemberId, setTaskMemberId, taskMemberRole, setTaskMemberRole,
    customerSearch, setCustomerSearch, employeeSearch, setEmployeeSearch,
    employeeOptions, customerOptions, selectEmployee, selectCustomer,
    newName, setNewName, newCustomerId, setNewCustomerId, newManagerId, setNewManagerId,
    editName, setEditName, editDescription, setEditDescription, editCustomerId, setEditCustomerId,
    memberId, setMemberId, memberRole, setMemberRole, reason, setReason, loading, error,
  };
}

export type GeneralProjectsData = ReturnType<typeof useGeneralProjectsData>;
