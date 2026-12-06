// BookVoice's Live Activity (Lock Screen + Dynamic Island) — replaces the expo-live-activity default view.
// No background tint is set, so iOS 26+ draws its own Liquid Glass behind it (older iOS: the system material).
import ActivityKit
import SwiftUI
import UIKit
import WidgetKit

// Must match the struct in the expo-live-activity module exactly (ActivityKit decodes it by name and fields).
struct LiveActivityAttributes: ActivityAttributes {
  struct ContentState: Codable, Hashable {
    var title: String
    var subtitle: String?
    var timerEndDateInMilliseconds: Double?
    var progress: Double?
    var imageName: String?
    var dynamicIslandImageName: String?
  }

  var name: String
  var backgroundColor: String?
  var titleColor: String?
  var subtitleColor: String?
  var progressViewTint: String?
  var progressViewLabelColor: String?
  var deepLinkUrl: String?
  var timerType: DynamicIslandTimerType?
  var padding: Int?
  var paddingDetails: PaddingDetails?
  var imagePosition: String?
  var imageWidth: Int?
  var imageHeight: Int?
  var imageWidthPercent: Double?
  var imageHeightPercent: Double?
  var imageAlign: String?
  var contentFit: String?

  enum DynamicIslandTimerType: String, Codable {
    case circular
    case digital
  }

  struct PaddingDetails: Codable, Hashable {
    var top: Int?
    var bottom: Int?
    var left: Int?
    var right: Int?
    var vertical: Int?
    var horizontal: Int?
  }
}

private func bvTint(_ a: LiveActivityAttributes) -> Color {
  a.progressViewTint.map { Color(hex: $0) } ?? Color(red: 1, green: 0.62, blue: 0.04)
}

private func bvURL(_ s: String?) -> URL? {
  guard let s, !s.isEmpty else { return nil }
  if s.contains("://") { return URL(string: s) }
  return URL(string: "bookvoice://" + s)
}

private func bvPercent(_ p: Double) -> String { "\(Int((min(max(p, 0), 1) * 100).rounded()))%" }

/// The app logo (from the widget's asset catalog), or a book symbol if it's missing.
private struct BVLogo: View {
  let name: String?
  let size: CGFloat
  let tint: Color
  var body: some View {
    if let name, let ui = UIImage.dynamic(assetNameOrPath: name) {
      Image(uiImage: ui)
        .resizable()
        .scaledToFill()
        .frame(width: size, height: size)
        .clipShape(RoundedRectangle(cornerRadius: size * 0.24, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: size * 0.24, style: .continuous).strokeBorder(.white.opacity(0.18), lineWidth: 0.5))
    } else {
      Image(systemName: "book.fill")
        .font(.system(size: size * 0.5, weight: .semibold))
        .foregroundStyle(tint)
        .frame(width: size, height: size)
    }
  }
}

/// A soft glassy progress capsule.
private struct BVBar: View {
  let value: Double
  let tint: Color
  var body: some View {
    GeometryReader { g in
      ZStack(alignment: .leading) {
        Capsule().fill(.white.opacity(0.16))
        Capsule()
          .fill(LinearGradient(colors: [tint.opacity(0.75), tint], startPoint: .leading, endPoint: .trailing))
          .frame(width: max(g.size.height, g.size.width * min(max(value, 0), 1)))
          .shadow(color: tint.opacity(0.55), radius: 4)
      }
    }
  }
}

private struct BVLockScreen: View {
  let state: LiveActivityAttributes.ContentState
  let attributes: LiveActivityAttributes
  var body: some View {
    let tint = bvTint(attributes)
    HStack(alignment: .center, spacing: 14) {
      BVLogo(name: state.imageName, size: 48, tint: tint)
      VStack(alignment: .leading, spacing: 5) {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
          Text(state.title)
            .font(.system(size: 17, weight: .semibold))
            .foregroundStyle(.primary)
            .lineLimit(1)
          Spacer(minLength: 6)
          if let p = state.progress {
            Text(bvPercent(p))
              .font(.system(size: 17, weight: .bold).monospacedDigit())
              .foregroundStyle(tint)
          }
        }
        if let sub = state.subtitle, !sub.isEmpty {
          Text(sub)
            .font(.system(size: 13, weight: .medium))
            .foregroundStyle(.secondary)
            .lineLimit(1)
        }
        if let p = state.progress {
          BVBar(value: p, tint: tint).frame(height: 6).padding(.top, 3)
        }
      }
    }
    .padding(.horizontal, 18)
    .padding(.vertical, 16)
  }
}

struct LiveActivityWidget: Widget {
  var body: some WidgetConfiguration {
    ActivityConfiguration(for: LiveActivityAttributes.self) { context in
      // No .activityBackgroundTint: iOS draws its glass background (a tint turns the glass off).
      BVLockScreen(state: context.state, attributes: context.attributes)
        .widgetURL(bvURL(context.attributes.deepLinkUrl))
    } dynamicIsland: { context in
      let tint = bvTint(context.attributes)
      return DynamicIsland {
        DynamicIslandExpandedRegion(.leading) {
          BVLogo(name: context.state.dynamicIslandImageName ?? context.state.imageName, size: 40, tint: tint)
            .padding(.leading, 4)
        }
        DynamicIslandExpandedRegion(.trailing) {
          if let p = context.state.progress {
            Text(bvPercent(p))
              .font(.system(size: 22, weight: .bold).monospacedDigit())
              .foregroundStyle(tint)
              .padding(.trailing, 4)
          }
        }
        DynamicIslandExpandedRegion(.center) {
          VStack(alignment: .leading, spacing: 2) {
            Text(context.state.title)
              .font(.system(size: 15, weight: .semibold))
              .lineLimit(1)
            if let sub = context.state.subtitle {
              Text(sub)
                .font(.system(size: 12, weight: .medium))
                .foregroundStyle(.secondary)
                .lineLimit(1)
            }
          }
          .frame(maxWidth: .infinity, alignment: .leading)
        }
        DynamicIslandExpandedRegion(.bottom) {
          if let p = context.state.progress {
            BVBar(value: p, tint: tint).frame(height: 6).padding(.horizontal, 6).padding(.top, 6)
          }
        }
      } compactLeading: {
        BVLogo(name: context.state.dynamicIslandImageName ?? context.state.imageName, size: 22, tint: tint)
      } compactTrailing: {
        if let p = context.state.progress {
          Text(bvPercent(p))
            .font(.system(size: 13, weight: .bold).monospacedDigit())
            .foregroundStyle(tint)
        }
      } minimal: {
        if let p = context.state.progress {
          Gauge(value: min(max(p, 0), 1)) {
            EmptyView()
          }
          .gaugeStyle(.accessoryCircularCapacity)
          .tint(tint)
        } else {
          BVLogo(name: context.state.dynamicIslandImageName ?? context.state.imageName, size: 20, tint: tint)
        }
      }
      .widgetURL(bvURL(context.attributes.deepLinkUrl))
    }
  }
}
