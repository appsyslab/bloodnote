import SwiftUI
import CompanionCore

struct HabitsSummaryColumn: View {
    @Bindable var store: CompanionStore

    private var today: String { DateKeys.todayUTC() }

    var body: some View {
        List {
            Section("Today's Overview") {
                let total = store.state.activeHabits.count
                let done = store.state.activeHabits.filter { store.isHabitCompleted($0.id, on: today) }.count
                HStack {
                    VStack(alignment: .leading, spacing: 4) {
                        Text("\(done) of \(total) completed")
                            .font(.headline)
                        Text(today)
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                    Spacer()
                    ProgressView(value: total == 0 ? 0 : Double(done) / Double(total))
                        .progressViewStyle(.circular)
                        .tint(.green)
                }
                .padding(.vertical, 4)
            }

            Section("Active Habits") {
                if store.state.activeHabits.isEmpty {
                    Text("No active habits yet.")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                } else {
                    ForEach(store.state.activeHabits) { habit in
                        let stats = store.habitStatsById[habit.id]
                        let doneToday = store.isHabitCompleted(habit.id, on: today)
                        HStack(spacing: 10) {
                            Button {
                                Task { await store.toggleHabit(habit.id, on: today) }
                            } label: {
                                Image(systemName: doneToday ? "checkmark.circle.fill" : "circle")
                                    .foregroundStyle(doneToday ? AppTheme.namedColor(habit.color) : .secondary)
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel(doneToday ? "Uncheck \(habit.name)" : "Check in \(habit.name)")
                            Image(systemName: habit.icon)
                                .foregroundStyle(AppTheme.namedColor(habit.color))
                                .frame(width: 20)
                            VStack(alignment: .leading, spacing: 2) {
                                Text(habit.name)
                                    .font(.subheadline.weight(.medium))
                                Text(habit.cadence.displayName)
                                    .font(.caption2)
                                    .foregroundStyle(.secondary)
                            }
                            Spacer()
                            if let streak = stats?.currentStreak, streak > 0 {
                                Label("\(streak)", systemImage: "flame.fill")
                                    .font(.caption.monospacedDigit())
                                    .foregroundStyle(.orange)
                            }
                        }
                    }
                }
            }
        }
        .navigationTitle("Habits")
    }
}

struct HabitsView: View {
    @Bindable var store: CompanionStore
    @State private var showAddSheet = false

    private var today: String { DateKeys.todayUTC() }
    private var last14Days: [String] { DateKeys.lastNDays(endingAt: today, count: 14) }

    var body: some View {
        ScrollView {
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 290), spacing: 16)], spacing: 16) {
                ForEach(store.state.activeHabits) { habit in
                    habitCard(habit)
                }
            }
            .padding(24)
        }
        .background(AppTheme.editorBackground)
        .navigationTitle("Daily Habits")
        .overlay {
            if store.state.activeHabits.isEmpty {
                ContentUnavailableView {
                    Label("No Habits Yet", systemImage: "flame")
                } description: {
                    Text("Track daily, weekday, or weekly routines with automatic streak calculation.")
                } actions: {
                    Button("Add Habit") {
                        showAddSheet = true
                    }
                    .buttonStyle(.borderedProminent)
                }
            }
        }
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Button {
                    showAddSheet = true
                } label: {
                    Label("Add Habit", systemImage: "plus")
                }
            }
        }
        .sheet(isPresented: $showAddSheet) {
            AddHabitSheet(store: store)
        }
    }

    private func habitCard(_ habit: Habit) -> some View {
        let stats = store.habitStatsById[habit.id]
        let doneToday = store.isHabitCompleted(habit.id, on: today)
        let color = AppTheme.namedColor(habit.color)

        return VStack(alignment: .leading, spacing: 14) {
            HStack {
                ZStack {
                    RoundedRectangle(cornerRadius: 10)
                        .fill(color.opacity(0.16))
                        .frame(width: 38, height: 38)
                    Image(systemName: habit.icon)
                        .foregroundStyle(color)
                        .font(.title3)
                }

                VStack(alignment: .leading, spacing: 2) {
                    Text(habit.name)
                        .font(.headline)
                    Text(habit.cadence.displayName)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }

                Spacer()

                Button {
                    Task { await store.toggleHabit(habit.id, on: today) }
                } label: {
                    Image(systemName: doneToday ? "checkmark.circle.fill" : "circle")
                        .font(.title2)
                        .foregroundStyle(doneToday ? color : .secondary)
                }
                .buttonStyle(.plain)
                .help(doneToday ? "Mark incomplete" : "Check in today")
            }

            // Metrics row
            HStack(spacing: 16) {
                metric(label: "Streak", value: "\(stats?.currentStreak ?? 0)d", accent: .orange)
                metric(label: "Best", value: "\(stats?.bestStreak ?? 0)d", accent: .primary)
                metric(label: "30d Rate", value: "\(Int(((stats?.completionRate30d ?? 0) * 100).rounded()))%", accent: color)
            }

            // Mini 14-day heatmap
            VStack(alignment: .leading, spacing: 6) {
                Text("Last 14 days")
                    .font(.caption2)
                    .foregroundStyle(.tertiary)
                HStack(spacing: 5) {
                    ForEach(last14Days, id: \.self) { day in
                        let hit = store.isHabitCompleted(habit.id, on: day)
                        Button {
                            Task { await store.toggleHabit(habit.id, on: day) }
                        } label: {
                            RoundedRectangle(cornerRadius: 4)
                                .fill(hit ? color : Color.primary.opacity(0.08))
                                .frame(height: 16)
                                .overlay(
                                    RoundedRectangle(cornerRadius: 4)
                                        .stroke(day == today ? color : Color.clear, lineWidth: 1.5)
                                )
                        }
                        .buttonStyle(.plain)
                        .help(day)
                    }
                }
            }
        }
        .padding(16)
        .background(AppTheme.cardBackground)
        .clipShape(RoundedRectangle(cornerRadius: 14))
        .overlay(RoundedRectangle(cornerRadius: 14).stroke(AppTheme.subtleBorder, lineWidth: 1))
        .contextMenu {
            Button("Delete Habit", role: .destructive) {
                Task { await store.deleteHabit(habit.id) }
            }
        }
    }

    private func metric(label: String, value: String, accent: Color) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(value)
                .font(.title3.bold().monospacedDigit())
                .foregroundStyle(accent)
            Text(label)
                .font(.caption2)
                .foregroundStyle(.secondary)
        }
    }
}

struct AddHabitSheet: View {
    @Environment(\.dismiss) private var dismiss
    @Bindable var store: CompanionStore

    @State private var name = ""
    @State private var icon = "flame.fill"
    @State private var color = "orange"
    @State private var cadence: HabitCadence = .daily

    private let iconOptions = ["flame.fill", "figure.walk", "book.fill", "drop.fill", "brain.head.profile", "sparkles", "dumbbell.fill", "moon.stars.fill"]
    private let colorOptions = ["orange", "green", "indigo", "teal", "blue", "purple", "pink"]

    var body: some View {
        NavigationStack {
            Form {
                TextField("Habit name", text: $name)
                Picker("Cadence", selection: $cadence) {
                    ForEach(HabitCadence.allCases) { c in
                        Text(c.displayName).tag(c)
                    }
                }
                Picker("Icon", selection: $icon) {
                    ForEach(iconOptions, id: \.self) { sym in
                        Label(sym, systemImage: sym).tag(sym)
                    }
                }
                Picker("Color", selection: $color) {
                    ForEach(colorOptions, id: \.self) { col in
                        Text(col.capitalized).tag(col)
                    }
                }
            }
            .formStyle(.grouped)
            .navigationTitle("New Habit")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Add") {
                        Task {
                            await store.createHabit(name: name, icon: icon, color: color, cadence: cadence)
                            dismiss()
                        }
                    }
                    .disabled(name.trimmingCharacters(in: .whitespaces).isEmpty)
                }
            }
        }
        .frame(minWidth: 360, minHeight: 280)
    }
}
